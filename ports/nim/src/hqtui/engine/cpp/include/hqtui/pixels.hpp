#ifndef HQTUI_PIXELS_HPP
#define HQTUI_PIXELS_HPP
// Full-color pixels, two to a cell.
//
// A half block paints its top half in the foreground and its bottom half in
// the background, so a cell is two roughly square pixels of any color. Braille
// gets eight dots from the same cell but only one color for all of them: use
// that for lines, and this for pictures.
#include <functional>
#include <hqtui.hpp>
#include <map>
#include <optional>
#include <vector>

namespace hqtui {
/// RGBA bytes, four per pixel, top row first.
struct PixelImage {
  int width = 0, height = 0;
  std::vector<std::uint8_t> data;
};

class PixelCanvas {
  /// Where a pixel is in `data`, or -1 off the canvas.
  std::ptrdiff_t index(double x, double y) const;

public:
  const int width, height;
  /// One color per pixel, row by row. 0 is transparent.
  std::vector<Color> data;

  /// `height` is in pixels: twice the rows it will cover.
  PixelCanvas(int width, int height);
  void clear(Color color = 0);
  Color get(double x, double y) const;
  /// Set one pixel. Off the canvas is ignored; `alpha` under 1 mixes with what
  /// is there.
  void set(double x, double y, Color, double alpha = 1);
  /// Add light: what sparks and beams do, rather than covering what is behind
  /// them.
  void add(double x, double y, Color, double amount = 1);
  void fill_rect(double x, double y, double width, double height, Color,
                 double alpha = 1);
  void line(double x0, double y0, double x1, double y1, Color,
            double alpha = 1);
  /// A filled disc.
  void disc(double cx, double cy, double radius, Color, double alpha = 1);
  /// Copy a picture on, scaled to fit inside the rectangle with its shape
  /// kept. The whole canvas, unless told otherwise.
  void image(const PixelImage &);
  void image(const PixelImage &, double x, double y, double width,
             double height);
};
/// Put a canvas on the screen. Transparent pixels leave the cell's background
/// alone.
void draw_pixels(Surface, const PixelCanvas &, int x = 0, int y = 0);

/// A color for every pixel, from where it is and when.
using Shader =
    std::function<Color(int x, int y, double time, int width, int height)>;
void draw_shader(Surface, double time, const Shader &);

struct Sprite {
  int width = 0, height = 0;
  /// Row by row; 0 is transparent.
  std::vector<Color> data;
};
/// Pixel art from text: each character is looked up in the palette, and one
/// that is not in it (a space, usually) is transparent.
Sprite create_sprite(const std::vector<std::string> &rows,
                     const std::map<char, Color> &palette);
void draw_sprite(PixelCanvas &, const Sprite &, double x, double y,
                 bool flip = false);

struct Tile {
  /// Drawn in every cell of the tile's kind. 0 for none.
  Color color = 0;
  std::optional<Sprite> sprite;
  bool solid = false;
};
/// A box in pixels, for things that move.
struct Body {
  double x = 0, y = 0, width = 0, height = 0;
};
/// Which sides of a body ran into something.
enum Hit {
  HQ_HIT_NONE = 0,
  HQ_HIT_LEFT = 1,
  HQ_HIT_RIGHT = 2,
  HQ_HIT_TOP = 4,
  HQ_HIT_BOTTOM = 8
};
struct TilePosition {
  int column, row;
};

class Tilemap {
  std::vector<std::string> cells_;
  std::map<char, Tile> tiles_;
  template <class F> bool over(const Body &, F test) const;

public:
  const int columns, rows;
  /// Pixels to a side.
  const int size;
  /// A map drawn as text, one character to a tile.
  Tilemap(std::vector<std::string> rows, std::map<char, Tile> tiles,
          int size = 8);
  /// The tile there, or a space off the map.
  char get(int column, int row) const;
  void set(int column, int row, char tile);
  /// Every place a tile appears, for spawning what the map marks.
  std::vector<TilePosition> find(char tile) const;
  bool solid(int column, int row) const;
  /// Whether a body overlaps any tile of this kind.
  bool touches(const Body &, char tile) const;
  /// Move a body, stopping it at solid tiles. One axis at a time, so running
  /// into a wall while falling slides down it. Returns the HQ_HIT_* sides.
  int move(Body &, double dx, double dy) const;
  /// Draw what the camera can see. `x` and `y` are the canvas's top-left on
  /// the map.
  void draw(PixelCanvas &, double x = 0, double y = 0) const;
  /// Where to put a view so a point is in the middle of it, without showing
  /// past the edges.
  std::pair<double, double> follow(double x, double y, double width,
                                   double height) const;
};
/// Do two bodies overlap?
inline bool overlaps(const Body &a, const Body &b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height &&
         b.y < a.y + a.height;
}
} // namespace hqtui
#endif
