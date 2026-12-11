#include "process_memory.hpp"
#include <sstream>
namespace demo {
namespace {
bool starts_with(const std::string &text, const std::string &start) {
  return text.compare(0, start.size(), start) == 0;
}
/// What kernels and people write, as text. A program may call itself anything,
/// so bytes that are not UTF-8 become the replacement character.
std::string valid_text(const std::string &raw) {
  std::string out;
  for (std::size_t i = 0; i < raw.size();) {
    unsigned char lead = raw[i];
    std::size_t length = lead < 0x80   ? 1
                         : lead < 0xc2 ? 0
                         : lead < 0xe0 ? 2
                         : lead < 0xf0 ? 3
                         : lead < 0xf5 ? 4
                                       : 0;
    bool good = length > 0 && i + length <= raw.size();
    for (std::size_t j = 1; good && j < length; j++)
      good = (static_cast<unsigned char>(raw[i + j]) & 0xc0) == 0x80;
    if (good && length > 2) {
      // Too long a spelling, half of a surrogate pair, or past the end.
      unsigned char second = raw[i + 1];
      good = !(lead == 0xe0 && second < 0xa0) &&
             !(lead == 0xed && second > 0x9f) &&
             !(lead == 0xf0 && second < 0x90) &&
             !(lead == 0xf4 && second > 0x8f);
    }
    if (good)
      out.append(raw, i, length);
    else
      out += "\xef\xbf\xbd";
    i += good ? length : 1;
  }
  return out;
}
/// A program's name from its command line, or "" when there is none.
std::string program_name(const std::string &args) {
  std::string first;
  std::istringstream(args) >> first;
  // Kernel threads are already bracketed names, not paths.
  if (starts_with(first, "["))
    return first;
  auto base = first.substr(first.rfind('/') + 1);
  return base.empty() ? first : base;
}
} // namespace

std::vector<AppReading> group_apps(const std::vector<ProcessMemory> &processes) {
  struct Group {
    std::int64_t own = 0, file = 0, shared = 0, resident = 0, processes = 0;
  };
  std::map<std::string, Group> groups;
  for (auto &p : processes) {
    auto &group = groups[p.name];
    group.own += p.own;
    group.file = std::max(group.file, p.file);
    group.shared = std::max(group.shared, p.shared);
    group.resident += p.own + p.file + p.shared;
    group.processes++;
  }
  std::vector<AppReading> out;
  for (auto &entry : groups) {
    auto &group = entry.second;
    out.push_back({entry.first, group.own + group.file + group.shared,
                   group.processes, group.resident});
  }
  return out;
}
std::string linux_name(const std::string &comm, const std::string &cmdline) {
  // Programs that rewrite their title leave one long argument:
  // "postgres: writer".
  auto title = program_name(cmdline.substr(0, cmdline.find('\0')));
  if (!title.empty() && title.back() == ':')
    title.pop_back();
  if (starts_with(title, "-"))
    title.erase(0, 1);
  // "/proc/self/exe" is how a browser starts itself again, and says nothing.
  if (title.empty() || title == "exe")
    return comm;
  // The kernel's name keeps spaces but is cut short; the title is whole but
  // ends at the first space. So the kernel's wins only where it extends the
  // other.
  auto name = starts_with(comm, title) ? comm : title;
  // Some titles carry a version, "next-server (v16", which would split one
  // program by release.
  return name.substr(0, name.find(" ("));
}
std::optional<ProcessMemory> parse_status(const std::string &status,
                                          const std::string &cmdline) {
  std::map<std::string, std::string> fields;
  std::istringstream in(status);
  for (std::string line; std::getline(in, line);) {
    auto colon = line.find(":\t");
    if (colon != line.npos)
      fields[line.substr(0, colon)] = line.substr(colon + 2);
  }
  auto kib = [&](const char *name) {
    return std::int64_t(std::strtoll(fields[name].c_str(), nullptr, 10));
  };
  auto resident = kib("VmRSS");
  if (resident <= 0)
    return {};
  ProcessMemory out;
  out.name = valid_text(
      linux_name(fields.count("Name") ? fields["Name"] : "-", cmdline));
  // Kernels before 4.5 do not split it up.
  if (!fields.count("RssAnon")) {
    out.own = resident;
    return out;
  }
  out.own = kib("RssAnon");
  out.file = kib("RssFile");
  out.shared = kib("RssShmem");
  return out;
}
} // namespace demo
