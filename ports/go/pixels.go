package hqtui

import "math"

// Full-color pixels, two to a cell.
//
// A half block paints its top half in the foreground and its bottom half in the
// background, so a cell is two roughly square pixels of any color. Braille gets
// eight dots from the same cell but only one color for all of them: use that
// for lines, and this for pictures.

// PixelImage is RGBA bytes, four per pixel, top row first.
type PixelImage struct {
	Width  int
	Height int
	Data   []byte
}

// PixelCanvas is a grid of colors. Positions floor to a pixel.
type PixelCanvas struct {
	Width  int
	Height int
	// Data is one color per pixel, row by row. 0 is transparent.
	Data []Color
}

// NewPixelCanvas takes its height in pixels: twice the rows it will cover.
func NewPixelCanvas(width, height int) *PixelCanvas {
	width, height = max(0, width), max(0, height)
	return &PixelCanvas{Width: width, Height: height, Data: make([]Color, width*height)}
}

// index is where a pixel is in Data, if it is on the canvas. A NaN is not.
func (c *PixelCanvas) index(x, y float64) (int, bool) {
	if !(x >= 0 && y >= 0 && x < float64(c.Width) && y < float64(c.Height)) {
		return 0, false
	}
	return int(y)*c.Width + int(x), true
}

// Clear fills the canvas. Zero makes it transparent.
func (c *PixelCanvas) Clear(color Color) {
	for i := range c.Data {
		c.Data[i] = color
	}
}

// Get is the color of a pixel, or 0 off the canvas.
func (c *PixelCanvas) Get(x, y float64) Color {
	if i, ok := c.index(x, y); ok {
		return c.Data[i]
	}
	return 0
}

// Set sets one pixel. Off the canvas is ignored; an alpha under 1 mixes with
// what is there.
func (c *PixelCanvas) Set(x, y float64, color Color, alpha float64) {
	i, ok := c.index(x, y)
	if !ok || alpha <= 0 {
		return
	}
	if alpha < 1 && c.Data[i] != 0 {
		color = c.Data[i].Mix(color, alpha)
	}
	c.Data[i] = color
}

// Add adds light: what sparks and beams do, rather than covering what is behind
// them.
func (c *PixelCanvas) Add(x, y float64, color Color, amount float64) {
	i, ok := c.index(x, y)
	if !ok {
		return
	}
	lit := func(under, light int) int {
		return min(255, under+int(math.Floor(float64(light)*amount)))
	}
	under := c.Data[i]
	c.Data[i] = RGB(lit(under.R(), color.R()), lit(under.G(), color.G()), lit(under.B(), color.B()))
}

func (c *PixelCanvas) FillRect(x, y, width, height float64, color Color, alpha float64) {
	x, y = math.Floor(x), math.Floor(y)
	x1 := math.Min(float64(c.Width), x+math.Floor(width))
	y1 := math.Min(float64(c.Height), y+math.Floor(height))
	for py := math.Max(0, y); py < y1; py++ {
		for px := math.Max(0, x); px < x1; px++ {
			c.Set(px, py, color, alpha)
		}
	}
}

func (c *PixelCanvas) Line(x0, y0, x1, y1 float64, color Color, alpha float64) {
	steps := math.Max(math.Abs(math.Floor(x1)-math.Floor(x0)), math.Abs(math.Floor(y1)-math.Floor(y0)))
	// A coordinate that ran away must not draw for a minute, off the screen.
	if !(steps <= float64((c.Width+c.Height)*8)) {
		return
	}
	for i := 0.0; i <= steps; i++ {
		t := 0.0
		if steps > 0 {
			t = i / steps
		}
		// The conversions forbid fused multiply-add, which would round
		// differently on arm64.
		c.Set(x0+float64((x1-x0)*t), y0+float64((y1-y0)*t), color, alpha)
	}
}

// Disc is a filled circle.
func (c *PixelCanvas) Disc(cx, cy, radius float64, color Color, alpha float64) {
	if !(radius >= 0) {
		return
	}
	y1 := math.Min(float64(c.Height-1), math.Floor(cy+radius))
	x1 := math.Min(float64(c.Width-1), math.Floor(cx+radius))
	for y := math.Max(0, math.Floor(cy-radius)); y <= y1; y++ {
		for x := math.Max(0, math.Floor(cx-radius)); x <= x1; x++ {
			dx, dy := x+0.5-cx, y+0.5-cy
			if float64(dx*dx)+float64(dy*dy) <= radius*radius {
				c.Set(x, y, color, alpha)
			}
		}
	}
}

// Image copies a picture on, scaled to fit inside the rectangle with its shape
// kept.
func (c *PixelCanvas) Image(image PixelImage, x, y, width, height float64) {
	iw, ih := image.Width, image.Height
	if iw <= 0 || ih <= 0 || len(image.Data) < iw*ih*4 {
		return
	}
	scale := math.Min(width/float64(iw), height/float64(ih))
	w := max(1, int(float64(iw)*scale))
	h := max(1, int(float64(ih)*scale))
	left := math.Floor(x + (width-float64(w))/2)
	top := math.Floor(y + (height-float64(h))/2)
	for py := 0; py < h; py++ {
		// Averaged over the source pixels each one covers: picking a single
		// one turns a shrunk photo into noise.
		sy0 := py * ih / h
		sy1 := max(sy0+1, (py+1)*ih/h)
		for px := 0; px < w; px++ {
			sx0 := px * iw / w
			sx1 := max(sx0+1, (px+1)*iw/w)
			r, g, b, a := 0, 0, 0, 0
			for sy := sy0; sy < sy1; sy++ {
				for sx := sx0; sx < sx1; sx++ {
					p := image.Data[(sy*iw+sx)*4:]
					alpha := int(p[3])
					r += int(p[0]) * alpha
					g += int(p[1]) * alpha
					b += int(p[2]) * alpha
					a += alpha
				}
			}
			if a > 0 {
				opacity := float64(a) / float64(255*(sy1-sy0)*(sx1-sx0))
				c.Set(left+float64(px), top+float64(py), RGB(r/a, g/a, b/a), opacity)
			}
		}
	}
}

// DrawPixels puts a canvas on the screen. Transparent pixels leave the cell's
// background alone.
func DrawPixels(s Surface, c *PixelCanvas, x, y int) {
	for row := 0; row*2 < c.Height; row++ {
		for col := 0; col < c.Width; col++ {
			top, below := c.Data[row*2*c.Width+col], Color(0)
			if row*2+1 < c.Height {
				below = c.Data[(row*2+1)*c.Width+col]
			}
			switch {
			case top == 0 && below == 0:
			case top == below:
				s.Glyph(x+col, y+row, ' ', Style{Bg: &top})
			case top == 0:
				// A lower half block, rather than an upper one over a
				// background that would have to be guessed.
				s.Glyph(x+col, y+row, '▄', Style{Fg: &below})
			case below == 0:
				s.Glyph(x+col, y+row, '▀', Style{Fg: &top})
			default:
				s.Glyph(x+col, y+row, '▀', Style{Fg: &top, Bg: &below})
			}
		}
	}
}

// Shader is a color for a pixel, from where it is and when.
type Shader func(x, y int, time float64, width, height int) Color

// DrawShader covers a surface with a shader at `time` seconds.
func DrawShader(s Surface, time float64, shader Shader) {
	c := NewPixelCanvas(s.Width(), s.Height()*2)
	for y := 0; y < c.Height; y++ {
		for x := 0; x < c.Width; x++ {
			c.Data[y*c.Width+x] = shader(x, y, time, c.Width, c.Height)
		}
	}
	DrawPixels(s, c, 0, 0)
}

// ------------------------------------------------------------------- sprites

// Sprite is a small picture: colors row by row, with 0 transparent.
type Sprite struct {
	Width  int
	Height int
	Data   []Color
}

// NewSprite is pixel art from text: each character is looked up in the palette,
// and one that is not in it (a space, usually) is transparent.
func NewSprite(rows []string, palette map[rune]Color) Sprite {
	cells, width := textGrid(rows)
	out := Sprite{Width: width, Height: len(rows)}
	for _, row := range cells {
		for _, cell := range row {
			out.Data = append(out.Data, palette[cell])
		}
	}
	return out
}

// textGrid is text as characters, every row padded to the widest.
func textGrid(rows []string) ([][]rune, int) {
	cells := make([][]rune, len(rows))
	width := 0
	for i, row := range rows {
		cells[i] = []rune(row)
		width = max(width, len(cells[i]))
	}
	for i := range cells {
		for len(cells[i]) < width {
			cells[i] = append(cells[i], ' ')
		}
	}
	return cells, width
}

// DrawSprite draws at the nearest pixel, mirrored left to right when flip.
func DrawSprite(c *PixelCanvas, sprite Sprite, x, y float64, flip bool) {
	left, top := roundHalfUp(x), roundHalfUp(y)
	for sy := 0; sy < sprite.Height; sy++ {
		for sx := 0; sx < sprite.Width; sx++ {
			from := sx
			if flip {
				from = sprite.Width - 1 - sx
			}
			if color := sprite.Data[sy*sprite.Width+from]; color != 0 {
				c.Set(left+float64(sx), top+float64(sy), color, 1)
			}
		}
	}
}

// ------------------------------------------------------------------- tilemap

// Tile is one kind of tile. With no color and no sprite it is empty.
type Tile struct {
	Color  *Color
	Sprite *Sprite
	// Solid stops a Body.
	Solid bool
}

// Body is a box in pixels, for things that move.
type Body struct{ X, Y, Width, Height float64 }

// Overlaps reports whether two bodies share any space.
func (b Body) Overlaps(o Body) bool {
	return b.X < o.X+o.Width && o.X < b.X+b.Width && b.Y < o.Y+o.Height && o.Y < b.Y+b.Height
}

// Hit is which sides of a body ran into something.
type Hit uint8

const (
	HitLeft Hit = 1 << iota
	HitRight
	HitTop
	HitBottom
	HitNone Hit = 0
)

// Tilemap is a map drawn as text, one character to a tile.
type Tilemap struct {
	Columns int
	Rows    int
	Tiles   map[rune]Tile
	// Size is pixels to a side.
	Size  int
	cells [][]rune
}

// NewTilemap makes a map whose tiles are size pixels to a side; zero means 8.
func NewTilemap(rows []string, tiles map[rune]Tile, size int) *Tilemap {
	if size <= 0 {
		size = 8
	}
	cells, columns := textGrid(rows)
	return &Tilemap{Columns: columns, Rows: len(rows), Tiles: tiles, Size: size, cells: cells}
}

func (m *Tilemap) on(column, row int) bool {
	return column >= 0 && row >= 0 && column < m.Columns && row < m.Rows
}

// Get is the tile at a place, or a space off the map.
func (m *Tilemap) Get(column, row int) rune {
	if !m.on(column, row) {
		return ' '
	}
	return m.cells[row][column]
}

func (m *Tilemap) Set(column, row int, tile rune) {
	if m.on(column, row) {
		m.cells[row][column] = tile
	}
}

// TilePosition is a place on a Tilemap, in tiles.
type TilePosition struct{ Column, Row int }

// Find is every place a tile appears, for spawning what the map marks.
func (m *Tilemap) Find(tile rune) []TilePosition {
	var out []TilePosition
	for row, cells := range m.cells {
		for column, cell := range cells {
			if cell == tile {
				out = append(out, TilePosition{column, row})
			}
		}
	}
	return out
}

func (m *Tilemap) Solid(column, row int) bool { return m.Tiles[m.Get(column, row)].Solid }

// Touches reports whether a body overlaps any tile of this kind.
func (m *Tilemap) Touches(body Body, tile rune) bool {
	return m.over(body, func(column, row int) bool { return m.Get(column, row) == tile })
}

func (m *Tilemap) over(body Body, test func(column, row int) bool) bool {
	size := float64(m.Size)
	x0, x1 := math.Floor(body.X/size), math.Ceil((body.X+body.Width)/size)
	y0, y1 := math.Floor(body.Y/size), math.Ceil((body.Y+body.Height)/size)
	// What is off the map is empty, however far off it goes.
	x0, x1 = math.Max(-1, x0), math.Min(float64(m.Columns+1), x1)
	y0, y1 = math.Max(-1, y0), math.Min(float64(m.Rows+1), y1)
	for row := y0; row < y1; row++ {
		for column := x0; column < x1; column++ {
			if test(int(column), int(row)) {
				return true
			}
		}
	}
	return false
}

// Move moves a body, stopping it at solid tiles. One axis at a time, so running
// into a wall while falling slides down it. Returns the sides it hit.
func (m *Tilemap) Move(body *Body, dx, dy float64) Hit {
	hit := HitNone
	size := float64(m.Size)
	far := math.Max(math.Abs(dx), math.Abs(dy))
	if math.IsNaN(far) || math.IsInf(far, 0) {
		return hit
	}
	solid := func() bool { return m.over(*body, m.Solid) }
	// step is one axis: along is the body's position on it, and long its size.
	step := func(along *float64, long, to, by float64, before, after Hit) {
		if by == 0 || hit&(before|after) != 0 {
			return
		}
		*along = to
		if !solid() {
			return
		}
		if by > 0 {
			*along = math.Ceil((*along+long)/size-1)*size - long
			hit |= after
		} else {
			*along = (math.Floor(*along/size) + 1) * size
			hit |= before
		}
	}
	// In steps no longer than a tile, or something fast passes through a wall.
	steps := math.Max(1, math.Ceil(far/size))
	x, y := body.X, body.Y
	for i := 1.0; i <= steps; i++ {
		step(&body.X, body.Width, x+dx*i/steps, dx, HitLeft, HitRight)
		step(&body.Y, body.Height, y+dy*i/steps, dy, HitTop, HitBottom)
	}
	return hit
}

// Draw draws what the camera can see. x and y are the canvas's top left on the
// map.
func (m *Tilemap) Draw(c *PixelCanvas, x, y float64) {
	ox, oy := int(roundHalfUp(x)), int(roundHalfUp(y))
	for row := floorDiv(oy, m.Size); row*m.Size < oy+c.Height; row++ {
		for column := floorDiv(ox, m.Size); column*m.Size < ox+c.Width; column++ {
			tile := m.Tiles[m.Get(column, row)]
			left, top := float64(column*m.Size-ox), float64(row*m.Size-oy)
			if tile.Color != nil {
				c.FillRect(left, top, float64(m.Size), float64(m.Size), *tile.Color, 1)
			}
			if tile.Sprite != nil {
				DrawSprite(c, *tile.Sprite, left, top, false)
			}
		}
	}
}

// Follow is where to put a view so a point is in the middle of it, without
// showing past the edges.
func (m *Tilemap) Follow(x, y, width, height float64) (float64, float64) {
	clamp := func(value, most float64) float64 {
		return math.Max(0, math.Min(value, math.Max(0, most)))
	}
	return clamp(x-width/2, float64(m.Columns*m.Size)-width), clamp(y-height/2, float64(m.Rows*m.Size)-height)
}
