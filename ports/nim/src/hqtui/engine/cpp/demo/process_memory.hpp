#pragma once
// Memory by app, from every process on the machine. Native counterpart of
// apps/demo/src/system/apps.ts. The parsing is separate from the reading, so
// it can be tested without either /proc or the processes in question.
#include "memory_model.hpp"
namespace demo {
/// One process. Where the kernel cannot tell shared pages apart, it all counts
/// as its own.
struct ProcessMemory {
  std::string name;
  /// KiB nobody else has.
  std::int64_t own = 0;
  /// KiB mapped from files, which other processes of the program usually map
  /// too.
  std::int64_t file = 0;
  /// KiB of shared memory, such as a database's buffers.
  std::int64_t shared = 0;
};
/// Add processes up into apps. Resident size counts a shared page once for each
/// process that maps it, so fifty database workers look like fifty databases.
/// Within an app, shared pages count once: as many as the process with the
/// most.
std::vector<AppReading> group_apps(const std::vector<ProcessMemory> &);
/// A program's name from /proc: its first argument, checked against the
/// kernel's short name for it.
std::string linux_name(const std::string &comm, const std::string &cmdline);
/// One process from /proc/<pid>/status, or nothing for a kernel thread, which
/// holds no memory of its own.
std::optional<ProcessMemory> parse_status(const std::string &status,
                                          const std::string &cmdline);
} // namespace demo
