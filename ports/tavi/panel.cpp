// HQTUI owns the terminal and metric sampling. Tavi owns the formulas,
// ordering, labels and widget choices in examples/dashboard.tavi.
#include "model.hpp"
#include <cmath>
extern "C" {
#include "kernel.h"
#include "machine.h"
struct tavi_snapshot machine = {};
}

namespace demo {
void tavi_panel(UI &ui, State &s, int, Constraint size) {
  constexpr double gib = 1024. * 1024 * 1024;
  const auto &cpu = s.data["cpu"];
  const auto &ram = s.data["memory"];
  const auto &disk = s.data["disks"].at(0);
  const auto &net = s.data["network"];
  // Same snapshot as the other panels, including in --sim and --snapshot.
  machine = {cpu["total"].n() * 100, ram["used"].n() / gib,
             ram["total"].n() / gib, disk["used"].n() / gib,
             disk["total"].n() / gib, double(cpu["cores"].array().size()),
             cpu["load"].at(0).n(), s.data["system"]["uptime"].n(),
             net["downRate"].n() / 1024, net["upRate"].n() / 1024};
  double values[64] = {};
  if (tavi_has_input() || tavi_charts() || tavi_values() > 64)
    throw std::runtime_error("Use numeric outputs without stdin or charts in the Tavi panel");
  tavi_eval(nullptr, 0, values);
  ui.panel("Tavi", [values](UI &p) {
    for (int i = 0; i < tavi_fields(); ++i) {
      const std::string label = tavi_label(i);
      const double value = values[i];
      if (!std::isfinite(value)) {
        p.keys({kv(label, "n/a", p.t().muted)});
      } else if (tavi_widget(i) == 1) {
        Meter bar;
        bar.value = value;
        bar.max = 100;
        bar.label = label;
        bar.segmented = true;
        p.meter(bar);
      } else if (tavi_widget(i) == 2) {
        Progress bar;
        bar.value = value;
        bar.max = 100;
        bar.label = label;
        bar.color = p.t().accent;
        p.progress(bar);
      } else {
        p.keys({kv(label, fixed(value, value == std::floor(value) ? 0 : 2),
                   p.t().accent)});
      }
    }
  }, size);
}
} // namespace demo
