#include <algorithm>
#include <cmath>
#include <hqtui/pixels.hpp>

namespace hqtui {
/// A coordinate as an int, held inside what an int can hold.
static int whole(double n) {
  return int(std::clamp(std::isnan(n) ? 0. : std::floor(n), -1e9, 1e9));
}

PixelCanvas::PixelCanvas(int w, int h)
    : width(std::max(0, w)), height(std::max(0, h)),
      data(std::size_t(width) * std::size_t(height)) {}
std::ptrdiff_t PixelCanvas::index(double x, double y) const {
  x = std::floor(x);
  y = std::floor(y);
  if (!(x >= 0 && y >= 0 && x < width && y < height))
    return -1;
  return std::ptrdiff_t(y) * width + std::ptrdiff_t(x);
}
void PixelCanvas::clear(Color color) {
  std::fill(data.begin(), data.end(), color);
}
Color PixelCanvas::get(double x, double y) const {
  auto i = index(x, y);
  return i < 0 ? 0 : data[std::size_t(i)];
}
void PixelCanvas::set(double x, double y, Color color, double alpha) {
  auto i = index(x, y);
  if (i < 0 || !(alpha > 0))
    return;
  auto &pixel = data[std::size_t(i)];
  pixel = alpha >= 1 || pixel == 0 ? color : hq_mix(pixel, color, alpha);
}
void PixelCanvas::add(double x, double y, Color color, double amount) {
  auto i = index(x, y);
  if (i < 0)
    return;
  auto &pixel = data[std::size_t(i)];
  auto lit = [&](int shift) {
    return std::clamp(int((pixel >> shift) & 255) +
                          whole(double((color >> shift) & 255) * amount),
                      0, 255);
  };
  pixel = hq_rgb(lit(16), lit(8), lit(0));
}
void PixelCanvas::fill_rect(double x, double y, double w, double h, Color color,
                            double alpha) {
  int x1 = std::min(width, whole(x) + whole(w)),
      y1 = std::min(height, whole(y) + whole(h));
  for (int py = std::max(0, whole(y)); py < y1; py++)
    for (int px = std::max(0, whole(x)); px < x1; px++)
      set(px, py, color, alpha);
}
void PixelCanvas::line(double x0, double y0, double x1, double y1, Color color,
                       double alpha) {
  double steps = std::max(std::abs(std::floor(x1) - std::floor(x0)),
                          std::abs(std::floor(y1) - std::floor(y0)));
  // A coordinate that ran away must not draw for a minute, off the screen.
  if (!std::isfinite(x0 + y0 + x1 + y1) ||
      !(steps <= (double(width) + height) * 8))
    return;
  for (int i = 0; i <= steps; i++) {
    double t = steps == 0 ? 0 : i / steps;
    set(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, color, alpha);
  }
}
void PixelCanvas::disc(double cx, double cy, double radius, Color color,
                       double alpha) {
  if (!(radius >= 0))
    return;
  int x1 = std::min(width - 1, whole(cx + radius)),
      y1 = std::min(height - 1, whole(cy + radius));
  for (int y = std::max(0, whole(cy - radius)); y <= y1; y++)
    for (int x = std::max(0, whole(cx - radius)); x <= x1; x++) {
      double dx = x + .5 - cx, dy = y + .5 - cy;
      if (dx * dx + dy * dy <= radius * radius)
        set(x, y, color, alpha);
    }
}
void PixelCanvas::image(const PixelImage &picture) {
  image(picture, 0, 0, width, height);
}
void PixelCanvas::image(const PixelImage &picture, double x, double y,
                        double room_x, double room_y) {
  if (picture.width <= 0 || picture.height <= 0 ||
      picture.data.size() / 4 / std::size_t(picture.width) <
          std::size_t(picture.height))
    return;
  double scale = std::min(room_x / picture.width, room_y / picture.height);
  int w = std::max(1, whole(picture.width * scale)),
      h = std::max(1, whole(picture.height * scale));
  int left = whole(x + (room_x - w) / 2), top = whole(y + (room_y - h) / 2);
  auto source = [](int at, int size, int out) {
    return int(std::int64_t(at) * size / out);
  };
  for (int py = 0; py < h; py++) {
    // Averaged over the source pixels each one covers: picking a single one
    // turns a shrunk photo into noise.
    int sy0 = source(py, picture.height, h),
        sy1 = std::max(sy0 + 1, source(py + 1, picture.height, h));
    for (int px = 0; px < w; px++) {
      int sx0 = source(px, picture.width, w),
          sx1 = std::max(sx0 + 1, source(px + 1, picture.width, w));
      double r = 0, g = 0, b = 0, a = 0;
      for (int sy = sy0; sy < sy1; sy++)
        for (int sx = sx0; sx < sx1; sx++) {
          auto *pixel = &picture.data[(std::size_t(sy) *
                                           std::size_t(picture.width) +
                                       std::size_t(sx)) *
                                      4];
          double alpha = pixel[3];
          r += pixel[0] * alpha;
          g += pixel[1] * alpha;
          b += pixel[2] * alpha;
          a += alpha;
        }
      if (a == 0)
        continue;
      set(left + px, top + py, hq_rgb(whole(r / a), whole(g / a), whole(b / a)),
          a / (255. * (sy1 - sy0) * (sx1 - sx0)));
    }
  }
}

void draw_pixels(Surface s, const PixelCanvas &canvas, int x, int y) {
  for (int row = 0; row * 2 < canvas.height; row++)
    for (int col = 0; col < canvas.width; col++) {
      Color top = canvas.get(col, row * 2), below = canvas.get(col, row * 2 + 1);
      if (!top && !below)
        continue;
      if (top == below)
        s.set(x + col, y + row, ' ', Style().background(top));
      // A lower half block, rather than an upper one over a background that
      // would have to be guessed.
      else if (!top)
        s.set(x + col, y + row, 0x2584, Style().foreground(below));
      else if (!below)
        s.set(x + col, y + row, 0x2580, Style().foreground(top));
      else
        s.set(x + col, y + row, 0x2580,
              Style().foreground(top).background(below));
    }
}
void draw_shader(Surface s, double time, const Shader &shader) {
  PixelCanvas canvas(s.rect().width, s.rect().height * 2);
  for (int y = 0; y < canvas.height; y++)
    for (int x = 0; x < canvas.width; x++)
      canvas.data[std::size_t(y) * std::size_t(canvas.width) + std::size_t(x)] =
          shader(x, y, time, canvas.width, canvas.height);
  draw_pixels(s, canvas);
}

static std::size_t widest(const std::vector<std::string> &rows) {
  std::size_t w = 0;
  for (auto &row : rows)
    w = std::max(w, row.size());
  return w;
}
Sprite create_sprite(const std::vector<std::string> &rows,
                     const std::map<char, Color> &palette) {
  Sprite out;
  out.width = int(widest(rows));
  out.height = int(rows.size());
  for (auto &row : rows)
    for (std::size_t x = 0; x < std::size_t(out.width); x++) {
      auto found = palette.find(x < row.size() ? row[x] : ' ');
      out.data.push_back(
          x < row.size() && found != palette.end() ? found->second : 0);
    }
  return out;
}
void draw_sprite(PixelCanvas &canvas, const Sprite &sprite, double x, double y,
                 bool flip) {
  double left = std::floor(x + .5), top = std::floor(y + .5);
  for (int sy = 0; sy < sprite.height; sy++)
    for (int sx = 0; sx < sprite.width; sx++) {
      auto at = std::size_t(sy) * std::size_t(sprite.width) +
                std::size_t(flip ? sprite.width - 1 - sx : sx);
      if (Color color = sprite.data.at(at))
        canvas.set(left + sx, top + sy, color);
    }
}

Tilemap::Tilemap(std::vector<std::string> map, std::map<char, Tile> tiles,
                 int size)
    : cells_(std::move(map)), tiles_(std::move(tiles)),
      columns(int(widest(cells_))), rows(int(cells_.size())),
      size(std::max(1, size)) {
  for (auto &row : cells_)
    row.resize(std::size_t(columns), ' ');
}
char Tilemap::get(int column, int row) const {
  return column < 0 || row < 0 || column >= columns || row >= rows
             ? ' '
             : cells_[std::size_t(row)][std::size_t(column)];
}
void Tilemap::set(int column, int row, char tile) {
  if (column >= 0 && row >= 0 && column < columns && row < rows)
    cells_[std::size_t(row)][std::size_t(column)] = tile;
}
std::vector<TilePosition> Tilemap::find(char tile) const {
  std::vector<TilePosition> out;
  for (int row = 0; row < rows; row++)
    for (int column = 0; column < columns; column++)
      if (get(column, row) == tile)
        out.push_back({column, row});
  return out;
}
bool Tilemap::solid(int column, int row) const {
  auto tile = tiles_.find(get(column, row));
  return tile != tiles_.end() && tile->second.solid;
}
template <class F> bool Tilemap::over(const Body &body, F test) const {
  int x1 = whole(std::ceil((body.x + body.width) / size)),
      y1 = whole(std::ceil((body.y + body.height) / size));
  for (int row = whole(body.y / size); row < y1; row++)
    for (int column = whole(body.x / size); column < x1; column++)
      if (test(column, row))
        return true;
  return false;
}
bool Tilemap::touches(const Body &body, char tile) const {
  return over(body, [&](int column, int row) {
    return get(column, row) == tile;
  });
}
int Tilemap::move(Body &body, double dx, double dy) const {
  if (!std::isfinite(dx) || !std::isfinite(dy))
    return HQ_HIT_NONE;
  auto blocked = [&] {
    return over(body, [&](int column, int row) { return solid(column, row); });
  };
  // Back against the tile it ran into.
  auto stop = [this](double at, double extent, bool forward) {
    return forward ? std::ceil((at + extent) / size - 1) * size - extent
                   : (std::floor(at / size) + 1) * size;
  };
  int hit = HQ_HIT_NONE;
  // In steps no longer than a tile, or something fast passes through a wall.
  const double steps = std::max(
      1., std::ceil(std::max(std::abs(dx), std::abs(dy)) / size));
  const double x = body.x, y = body.y;
  for (double i = 1; i <= steps; i++) {
    if (dx != 0 && !(hit & (HQ_HIT_LEFT | HQ_HIT_RIGHT))) {
      body.x = x + dx * i / steps;
      if (blocked()) {
        body.x = stop(body.x, body.width, dx > 0);
        hit |= dx > 0 ? HQ_HIT_RIGHT : HQ_HIT_LEFT;
      }
    }
    if (dy != 0 && !(hit & (HQ_HIT_TOP | HQ_HIT_BOTTOM))) {
      body.y = y + dy * i / steps;
      if (blocked()) {
        body.y = stop(body.y, body.height, dy > 0);
        hit |= dy > 0 ? HQ_HIT_BOTTOM : HQ_HIT_TOP;
      }
    }
  }
  return hit;
}
void Tilemap::draw(PixelCanvas &canvas, double x, double y) const {
  const int ox = whole(x + .5), oy = whole(y + .5);
  for (int row = whole(double(oy) / size); row * size < oy + canvas.height;
       row++)
    for (int column = whole(double(ox) / size);
         column * size < ox + canvas.width; column++) {
      auto tile = tiles_.find(get(column, row));
      if (tile == tiles_.end())
        continue;
      int left = column * size - ox, top = row * size - oy;
      if (tile->second.color)
        canvas.fill_rect(left, top, size, size, tile->second.color);
      if (tile->second.sprite)
        draw_sprite(canvas, *tile->second.sprite, left, top);
    }
}
std::pair<double, double> Tilemap::follow(double x, double y, double width,
                                          double height) const {
  auto hold = [](double value, double most) {
    return std::max(0., std::min(value, std::max(0., most)));
  };
  return {hold(x - width / 2, double(columns) * size - width),
          hold(y - height / 2, double(rows) * size - height)};
}
} // namespace hqtui
