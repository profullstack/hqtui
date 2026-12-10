package hqtui

import "testing"

// kitCells draws, and compares with rows of run-length cells
// [count, text, fg, bg, attrs].
func kitCells(t *testing.T, want any, what string, draw func(Surface)) {
	t.Helper()
	width, height := i(get(want, "width")), i(get(want, "height"))
	theme := ResolveTheme(str(get(want, "theme")))
	buffer := NewFrameBuffer(width, height)
	buffer.Clear(theme.Background, theme.Foreground)
	draw(RootSurface(buffer, theme))
	rows := arr(get(want, "rows"))
	same(t, len(rows), height, what)
	for y, row := range rows {
		x := 0
		for _, run := range arr(row) {
			cell := arr(run)
			for n := i(cell[0]); n > 0; n-- {
				at := buffer.Index(x, y)
				got := []any{CellText(buffer.Chars[at]), buffer.Fg[at], buffer.Bg[at], buffer.Attrs[at]}
				if CellText(buffer.Chars[at]) != str(cell[1]) || buffer.Fg[at] != colorOf(cell[2]) ||
					buffer.Bg[at] != colorOf(cell[3]) || buffer.Attrs[at] != Attrs(i(cell[4])) {
					t.Fatalf("%s: cell %d,%d of %q: got %v, want %v", what, x, y, buffer.RowText(y), got, cell[1:])
				}
				x++
			}
		}
		same(t, x, width, what)
	}
}

func floats(v any) []float64 {
	var out []float64
	for _, n := range arr(v) {
		out = append(out, num(n))
	}
	return out
}

func kitBody(v any) Body {
	n := floats(v)
	return Body{n[0], n[1], n[2], n[3]}
}

func TestKitPixels(t *testing.T) {
	p := kit(t, "pixels")
	palette := map[rune]Color{}
	for k, v := range get(get(p, "sprite"), "palette").(obj) {
		palette[[]rune(k)[0]] = colorOf(v)
	}
	sprite := NewSprite(strs(get(get(p, "sprite"), "rows")), palette)
	tiles := map[rune]Tile{}
	for _, v := range arr(get(get(p, "map"), "tiles")) {
		tile := Tile{Solid: boolean(get(v, "solid")), Color: optColor(v, "color")}
		if boolean(get(v, "sprite")) {
			tile.Sprite = &sprite
		}
		tiles[[]rune(str(get(v, "char")))[0]] = tile
	}
	world := NewTilemap(strs(get(get(p, "map"), "rows")), tiles, i(get(get(p, "map"), "size")))

	for _, c := range arr(get(p, "scenes")) {
		kitCells(t, get(c, "result"), str(get(c, "name")), func(s Surface) {
			px := NewPixelCanvas(s.Width(), s.Height()*2)
			for _, op := range arr(get(c, "ops")) {
				n := floats(op)[1:]
				switch name := str(arr(op)[0]); name {
				case "set":
					px.Set(n[0], n[1], Color(n[2]), n[3])
				case "add":
					px.Add(n[0], n[1], Color(n[2]), n[3])
				case "fillRect":
					px.FillRect(n[0], n[1], n[2], n[3], Color(n[4]), n[5])
				case "line":
					px.Line(n[0], n[1], n[2], n[3], Color(n[4]), n[5])
				case "disc":
					px.Disc(n[0], n[1], n[2], Color(n[3]), n[4])
				case "clear":
					px.Clear(Color(n[0]))
				case "sprite":
					DrawSprite(px, sprite, n[0], n[1], n[2] == 1)
				case "map":
					world.Draw(px, n[0], n[1])
				default:
					t.Fatalf("unknown op %s", name)
				}
			}
			DrawPixels(s, px, 0, 0)
		})
	}
	for _, c := range arr(get(p, "images")) {
		v := get(c, "image")
		image := PixelImage{Width: i(get(v, "width")), Height: i(get(v, "height"))}
		for _, n := range ints(get(v, "data")) {
			image.Data = append(image.Data, byte(n))
		}
		kitCells(t, get(c, "result"), "image", func(s Surface) {
			px := NewPixelCanvas(s.Width(), s.Height()*2)
			px.Image(image, 0, 0, float64(px.Width), float64(px.Height))
			DrawPixels(s, px, 0, 0)
		})
	}
	shader := get(p, "shader")
	kitCells(t, get(shader, "result"), "shader", func(s Surface) {
		DrawShader(s, num(get(shader, "time")), func(x, y int, time float64, _, _ int) Color {
			return RGB(x*10, y*20, int(time*30))
		})
	})
	for _, c := range arr(get(p, "moves")) {
		body, by := kitBody(get(c, "body")), floats(get(c, "by"))
		same(t, int(world.Move(&body, by[0], by[1])), i(get(c, "hit")), "hit")
		near(t, body.X, get(c, "x"), "moved x")
		near(t, body.Y, get(c, "y"), "moved y")
	}
	var found []TilePosition
	for _, c := range arr(get(p, "find")) {
		found = append(found, TilePosition{i(get(c, "column")), i(get(c, "row"))})
	}
	same(t, world.Find('@'), found, "find")
	for _, c := range arr(get(p, "follow")) {
		x, y := world.Follow(num(get(c, "x")), num(get(c, "y")), num(get(c, "width")), num(get(c, "height")))
		near(t, x, get(get(c, "at"), "x"), "follow x")
		near(t, y, get(get(c, "at"), "y"), "follow y")
	}
	for _, c := range arr(get(p, "overlaps")) {
		same(t, kitBody(get(c, "a")).Overlaps(kitBody(get(c, "b"))), boolean(get(c, "out")), "overlaps")
	}
	if !world.Touches(Body{9, 25, 2, 2}, '@') || world.Touches(Body{17, 25, 2, 2}, '@') {
		t.Error("touches")
	}
}
