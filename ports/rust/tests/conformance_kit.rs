//! The kit: motion, filtering, keymaps, Markdown, pixels and form controls,
//! against every vector in `kit.json`.

mod common;

use common::{fixture, scene, Json};

use hqtui::buffer::{Attrs, FrameBuffer, Style};
use hqtui::color::Color;
use hqtui::filter::{find_match, fuzzy_filter, fuzzy_match, highlight_matches, LineFilter};
use hqtui::graphics::{
    draw_pixels, draw_shader, overlaps, Body, PixelCanvas, PixelImage, Sprite, Tile, Tilemap,
};
use hqtui::input::{KeyEvent, MouseAction, MouseButton, MouseEvent};
use hqtui::keymap::{Binding, Keymap};
use hqtui::layout::Rect;
use hqtui::markdown::markdown_lines;
use hqtui::motion::{Easing, FixedStep, Spring, SpringOptions, Transition, TransitionOptions};
use hqtui::surface::Surface;
use hqtui::testing::render_to_screen;
use hqtui::text_edit::TextEditState;
use hqtui::theme::resolve_theme;
use hqtui::ui::{DragPhase, HitRegion, Interaction, PointerCapture};
use hqtui::unicode::cell_text;
use hqtui::widgets::*;

fn near(got: f64, want: &Json, what: &str) {
    assert!((got - want.f64()).abs() < 1e-6, "{what}: got {got}, want {}", want.f64());
}

fn strings(v: &Json) -> Vec<&str> {
    v.arr().iter().map(Json::str).collect()
}

fn numbers(v: &Json) -> Vec<usize> {
    v.arr().iter().map(Json::usize).collect()
}

fn flag(v: &Json, name: &str) -> bool {
    v.opt(name).is_some_and(Json::bool)
}

fn text(v: &Json, name: &str) -> Option<String> {
    v.opt(name).map(|s| s.str().to_string())
}

fn key(k: &str) -> KeyEvent {
    let name = if k == "+" { k } else { k.split('+').next_back().unwrap() };
    let char = if name == k && name.chars().count() == 1 {
        Some(name.to_string())
    } else {
        (k == "space").then(|| " ".to_string())
    };
    KeyEvent {
        name: name.into(),
        ctrl: k.starts_with("ctrl+"),
        alt: k.starts_with("alt+"),
        shift: k.starts_with("shift+"),
        char,
        key: k.into(),
        raw: String::new(),
    }
}

/// Draw, and compare with rows of run-length cells `[count, text, fg, bg, attrs]`.
fn check(want: &Json, what: &str, draw: impl FnOnce(&Surface)) {
    let (width, height) = (want.get("width").usize(), want.get("height").usize());
    let (buffer, surface) = scene(width, height, want.get("theme").str());
    draw(&surface);
    let buffer: &FrameBuffer = &buffer.borrow();
    for (y, row) in want.get("rows").arr().iter().enumerate() {
        let mut x = 0;
        for run in row.arr() {
            for _ in 0..run.at(0).usize() {
                let i = buffer.index(x, y);
                let got = (
                    cell_text(buffer.chars[i]),
                    buffer.fg[i].raw(),
                    buffer.bg[i].raw(),
                    buffer.attrs[i].bits() as u32,
                );
                let cell =
                    (run.at(1).str().to_string(), run.at(2).u32(), run.at(3).u32(), run.at(4).u32());
                assert_eq!(got, cell, "{what}: cell {x},{y} of {:?}", buffer.row_text(y));
                x += 1;
            }
        }
        assert_eq!(x, width, "{what}: row {y}");
    }
}

// ------------------------------------------------------------------- motion

fn easing(name: &str) -> Easing {
    match name {
        "linear" => Easing::Linear,
        "easeIn" => Easing::EaseIn,
        "easeOut" => Easing::EaseOut,
        "easeInOut" => Easing::EaseInOut,
        other => panic!("unknown easing {other:?}"),
    }
}

#[test]
fn motion() {
    let kit = fixture("kit");
    let motion = kit.get("motion");
    for case in motion.get("easings").arr() {
        for at in case.get("at").arr() {
            near(easing(case.get("name").str()).at(at.at(0).f64()), at.at(1), "easing");
        }
    }
    for case in motion.get("springs").arr() {
        let options = case.get("options");
        let default = SpringOptions::default();
        let option = |name: &str, default| options.opt(name).map_or(default, Json::f64);
        let mut spring = Spring::with_options(
            0.0,
            SpringOptions {
                stiffness: option("stiffness", default.stiffness),
                damping: option("damping", default.damping),
                mass: option("mass", default.mass),
                precision: option("precision", default.precision),
            },
        );
        for step in case.get("steps").arr() {
            let value = step.get("value").f64();
            match step.get("op").str() {
                "to" => drop(spring.to(value).value),
                "set" => drop(spring.set(value).value),
                _ => drop(spring.update(value)),
            }
            near(spring.value, step.get("at"), "spring");
            assert_eq!(spring.moving(), step.get("moving").bool(), "spring moving");
        }
    }
    for case in motion.get("transitions").arr() {
        let options = case.get("options");
        let mut transition = Transition::with_options(
            0.0,
            TransitionOptions {
                duration: options.get("duration").f64(),
                easing: options.opt("easing").map_or(Easing::default(), |e| easing(e.str())),
            },
        );
        for step in case.get("steps").arr() {
            let value = step.get("value").f64();
            match step.get("op").str() {
                "to" => drop(transition.to(value).value),
                "set" => drop(transition.set(value).value),
                _ => drop(transition.update(value)),
            }
            near(transition.value, step.get("at"), "transition");
            assert_eq!(transition.moving(), step.get("moving").bool(), "transition moving");
        }
    }
    for case in motion.get("fixedSteps").arr() {
        let mut clock = FixedStep::new(case.get("rate").f64()).most(case.get("most").f64());
        let mut ticks = 0;
        for update in case.get("updates").arr() {
            let alpha = clock.update(update.get("seconds").f64(), |_| ticks += 1);
            assert_eq!(ticks, update.get("ticks").usize(), "ticks");
            near(alpha, update.get("alpha"), "alpha");
        }
    }
}

// ------------------------------------------------------------------- filter

#[test]
fn filter() {
    let kit = fixture("kit");
    let filter = kit.get("filter");
    for case in filter.get("find").arr() {
        let (text, query) = (case.get("text").str(), case.get("query").str());
        let got = find_match(text, query).map(|m| (&text[..m.start], &text[m]));
        let want =
            case.opt("match").map(|m| (m.get("before").str(), m.get("matched").str()));
        assert_eq!(got, want, "find {query:?} in {text:?}");
    }
    for case in filter.get("highlight").arr() {
        let bold = Style::new().with_attrs(Attrs::BOLD);
        let spans = highlight_matches(
            case.get("text").str(),
            case.get("query").str(),
            bold,
            Style::NONE,
        );
        let got: Vec<(&str, bool)> =
            spans.iter().map(|s| (s.text.as_str(), s.style == bold)).collect();
        let want: Vec<(&str, bool)> =
            case.get("spans").arr().iter().map(|s| (s.at(0).str(), s.at(1).bool())).collect();
        assert_eq!(got, want);
    }
    for case in filter.get("fuzzy").arr() {
        let (text, query) = (case.get("text").str(), case.get("query").str());
        let got = fuzzy_match(text, query)
            .map(|m| (m.score, m.indices.iter().map(|i| &text[..*i]).collect::<Vec<_>>()));
        let want = case.opt("match").map(|m| (m.get("score").i64(), strings(m.get("before"))));
        assert_eq!(got, want, "fuzzy {query:?} in {text:?}");
    }
    for case in filter.get("fuzzyFilter").arr() {
        let items = strings(case.get("items"));
        let got: Vec<&str> =
            fuzzy_filter(&items, case.get("query").str(), |s| *s).into_iter().copied().collect();
        assert_eq!(got, strings(case.get("out")), "{}", case.get("query").str());
    }
    let lines = strings(filter.get("lines"));
    let mut lf = LineFilter::new();
    for case in filter.get("lineFilter").arr() {
        let done = lf.update(&lines, case.get("query").str(), case.get("budget").usize());
        let what = format!("{case:?}");
        assert_eq!(done, case.get("done").bool(), "{what}");
        assert_eq!(lf.count(), case.get("count").usize(), "{what}");
        assert_eq!(lf.at(0), case.opt("first").map(Json::usize), "{what}");
        let last = lf.count().checked_sub(1).and_then(|i| lf.at(i));
        assert_eq!(last, case.opt("last").map(Json::usize), "{what}");
    }
}

// ------------------------------------------------------------------- keymap

#[test]
fn keymap() {
    let kit = fixture("kit");
    let bindings: Vec<Binding> = kit
        .get("keymap")
        .get("bindings")
        .arr()
        .iter()
        .map(|b| {
            let keys = match b.get("keys") {
                Json::Str(key) => vec![key.as_str()],
                keys => strings(keys),
            };
            let mut binding = Binding::new(keys, b.get("action").str());
            binding.help = text(b, "help");
            match b.opt("scope") {
                Some(scope) => binding.scope(scope.str()),
                None => binding,
            }
        })
        .collect();
    for case in kit.get("keymap").get("cases").arr() {
        let mut map = Keymap::new(bindings.clone());
        for scope in strings(case.get("disabled")) {
            map.set_scope(scope, false);
        }
        let scopes = strings(case.get("scopes"));
        for m in case.get("matches").arr() {
            let action = map.action(&key(m.get("key").str()), &scopes);
            assert_eq!(action, m.opt("action").map(Json::str), "{case:?}");
        }
        let help = map.help(&scopes);
        let got: Vec<(&str, &str)> =
            help.iter().map(|h| (h.keys.as_str(), h.help.as_str())).collect();
        let want: Vec<(&str, &str)> = case
            .get("help")
            .arr()
            .iter()
            .map(|h| (h.get("keys").str(), h.get("help").str()))
            .collect();
        assert_eq!(got, want);
    }
}

#[test]
fn a_binding_can_be_conditional() {
    let map = Keymap::new(vec![Binding::new(["x"], "cut").help("Cut").when(|| false)]);
    assert_eq!(map.action(&key("x"), &[]), None);
    assert!(map.help(&[]).is_empty());
}

// ----------------------------------------------------------------- markdown

#[test]
fn markdown() {
    let kit = fixture("kit");
    for case in kit.get("markdown").arr() {
        let (source, width) = (case.get("source").str(), case.get("width").usize());
        let theme = resolve_theme(case.get("theme").str());
        let got: Vec<Vec<(String, u32, u32, u32)>> = markdown_lines(source, width, &theme)
            .into_iter()
            .map(|line| {
                line.into_iter()
                    .map(|span| {
                        let Style { fg, bg, attrs } = span.style;
                        let raw = |c: Option<Color>| c.unwrap_or_default().raw();
                        (span.text, raw(fg), raw(bg), attrs.unwrap_or_default().bits() as u32)
                    })
                    .collect()
            })
            .collect();
        let want: Vec<Vec<(String, u32, u32, u32)>> = case
            .get("lines")
            .arr()
            .iter()
            .map(|line| {
                line.arr()
                    .iter()
                    .map(|s| (s.at(0).str().into(), s.at(1).u32(), s.at(2).u32(), s.at(3).u32()))
                    .collect()
            })
            .collect();
        for (i, (g, w)) in got.iter().zip(&want).enumerate() {
            assert_eq!(g, w, "line {i} at {width} of {source:?}");
        }
        assert_eq!(got.len(), want.len(), "lines at {width} of {source:?}");
    }
}

// ------------------------------------------------------------------- pixels

fn kit_sprite(pixels: &Json) -> Sprite {
    let sprite = pixels.get("sprite");
    let Json::Obj(palette) = sprite.get("palette") else { panic!("no palette") };
    let palette: Vec<(char, Color)> =
        palette.iter().map(|(c, v)| (c.chars().next().unwrap(), common::color(v))).collect();
    Sprite::new(&strings(sprite.get("rows")), &palette)
}

fn kit_map(pixels: &Json) -> Tilemap {
    let map = pixels.get("map");
    let tiles = map.get("tiles").arr().iter().map(|t| {
        let tile = Tile {
            color: t.opt("color").map(common::color),
            sprite: t.get("sprite").bool().then(|| kit_sprite(pixels)),
            solid: t.get("solid").bool(),
        };
        (t.get("char").str().chars().next().unwrap(), tile)
    });
    Tilemap::new(&strings(map.get("rows")), tiles, map.get("size").usize())
}

#[test]
fn pixels() {
    let kit = fixture("kit");
    let pixels = kit.get("pixels");
    let (sprite, map) = (kit_sprite(pixels), kit_map(pixels));
    for case in pixels.get("scenes").arr() {
        check(case.get("result"), case.get("name").str(), |surface| {
            let mut px = PixelCanvas::new(surface.width(), surface.height() * 2);
            for op in case.get("ops").arr() {
                let n = |i: usize| op.at(i + 1).f64();
                let c = |i: usize| common::color(op.at(i + 1));
                match op.at(0).str() {
                    "set" => px.blend(n(0), n(1), c(2), n(3)),
                    "add" => px.add(n(0), n(1), c(2), n(3)),
                    "fillRect" => px.fill_rect(n(0), n(1), n(2), n(3), c(4), n(5)),
                    "line" => px.line(n(0), n(1), n(2), n(3), c(4), n(5)),
                    "disc" => px.disc(n(0), n(1), n(2), c(3), n(4)),
                    "clear" => px.clear(c(0)),
                    "sprite" => px.sprite(&sprite, n(0), n(1), n(2) == 1.0),
                    "map" => map.draw(&mut px, n(0), n(1)),
                    other => panic!("unknown pixel op {other:?}"),
                }
            }
            draw_pixels(surface, &px, 0, 0);
        });
    }
    for case in pixels.get("images").arr() {
        let image = case.get("image");
        let image = PixelImage {
            width: image.get("width").usize(),
            height: image.get("height").usize(),
            data: image.get("data").arr().iter().map(|b| b.u32() as u8).collect(),
        };
        check(case.get("result"), "image", |surface| {
            let mut px = PixelCanvas::new(surface.width(), surface.height() * 2);
            px.image(&image);
            draw_pixels(surface, &px, 0, 0);
        });
    }
    let shader = pixels.get("shader");
    check(shader.get("result"), "shader", |surface| {
        draw_shader(surface, shader.get("time").f64(), |p| {
            Color::rgb((p.x * 10.0) as u8, (p.y * 20.0) as u8, (p.time * 30.0) as u8)
        });
    });
}

#[test]
fn tilemaps() {
    let kit = fixture("kit");
    let pixels = kit.get("pixels");
    let map = kit_map(pixels);
    let body = |v: &Json| Body::new(v.at(0).f64(), v.at(1).f64(), v.at(2).f64(), v.at(3).f64());
    for case in pixels.get("moves").arr() {
        let mut moved = body(case.get("body"));
        let by = case.get("by");
        let hit = map.move_body(&mut moved, by.at(0).f64(), by.at(1).f64());
        let bits = [hit.left, hit.right, hit.top, hit.bottom];
        let bits: u32 = bits.iter().enumerate().map(|(i, b)| u32::from(*b) << i).sum();
        assert_eq!(bits, case.get("hit").u32(), "{case:?}");
        near(moved.x, case.get("x"), "x");
        near(moved.y, case.get("y"), "y");
    }
    let want: Vec<(usize, usize)> = pixels
        .get("find")
        .arr()
        .iter()
        .map(|f| (f.get("column").usize(), f.get("row").usize()))
        .collect();
    assert_eq!(map.find('@'), want);
    for case in pixels.get("follow").arr() {
        let n = |name: &str| case.get(name).f64();
        let (x, y) = map.follow(n("x"), n("y"), n("width"), n("height"));
        near(x, case.get("at").get("x"), "follow x");
        near(y, case.get("at").get("y"), "follow y");
    }
    for case in pixels.get("overlaps").arr() {
        let (a, b) = (body(case.get("a")), body(case.get("b")));
        assert_eq!(overlaps(&a, &b), case.get("out").bool());
    }
}

// -------------------------------------------------------------------- forms

fn slider_options(v: &Json) -> SliderOptions {
    let default = SliderRange::default();
    let number = |name: &str, default| v.opt(name).map_or(default, Json::f64);
    SliderOptions {
        value: v.get("value").f64(),
        range: SliderRange::new(
            number("min", default.min),
            number("max", default.max),
            number("step", default.step),
        ),
        label: text(v, "label"),
        focused: flag(v, "focused"),
        disabled: flag(v, "disabled"),
        ..Default::default()
    }
}

#[test]
fn sliders() {
    let kit = fixture("kit");
    for case in kit.get("forms").get("sliderKeys").arr() {
        let range = case.get("range");
        let n = |name: &str| range.get(name).f64();
        let range = SliderRange::new(n("min"), n("max"), n("step"));
        for out in case.get("out").arr() {
            let got = slider_key(case.get("value").f64(), &key(out.at(0).str()), &range);
            assert_eq!(got.is_none(), out.at(1).is_null(), "{case:?}");
            if let Some(got) = got {
                near(got, out.at(1), "slider key");
            }
        }
    }
    for case in kit.get("forms").get("sliders").arr() {
        let options = slider_options(case.get("options"));
        check(case.get("result"), &format!("{options:?}"), |s| draw_slider(s, &options));
        for at in case.get("valueAt").arr() {
            let x = at.at(0).i64() as isize;
            near(slider_value_at(x, case.get("width").usize(), &options), at.at(1), "value at");
        }
    }
}

fn choices_options(v: &Json, items: &Json) -> ChoicesOptions {
    ChoicesOptions {
        items: items
            .arr()
            .iter()
            .map(|item| Choice {
                label: item.get("label").str().into(),
                hint: text(item, "hint"),
                disabled: flag(item, "disabled"),
            })
            .collect(),
        multiple: flag(v, "multiple"),
        wrap: v.opt("loop").map_or(true, Json::bool),
        focused: flag(v, "focused"),
        ..Default::default()
    }
}

#[test]
fn choices() {
    let kit = fixture("kit");
    for case in kit.get("forms").get("choices").arr() {
        let mut options = choices_options(case.get("options"), case.get("items"));
        for step in case.get("steps").arr() {
            let next = choice_key(&options, &key(step.get("key").str()));
            assert_eq!(next.is_some(), step.get("handled").bool(), "{step:?}");
            options.state = next.unwrap_or(options.state);
            assert_eq!(options.state.index, step.get("index").usize(), "{step:?}");
            assert_eq!(options.state.chosen, numbers(step.get("chosen")), "{step:?}");
        }
        options.state = ChoiceState { chosen: vec![0], ..Default::default() };
        for click in case.get("clicks").arr() {
            let got = choice_click(&options, click.get("index").usize());
            assert_eq!(got.chosen, numbers(click.get("chosen")), "{click:?}");
        }
    }
    for case in kit.get("forms").get("choiceDraws").arr() {
        let want = case.get("options");
        let mut options = choices_options(want, want.get("items"));
        options.state.index = want.get("state").get("index").usize();
        options.state.chosen = numbers(want.get("state").get("chosen"));
        let height = case.get("result").get("height").usize();
        assert_eq!(choices_offset(height, &options), case.get("offset").usize());
        check(case.get("result"), "choices", |s| draw_choices(s, &options));
    }
}

#[test]
fn text_areas() {
    let kit = fixture("kit");
    let forms = kit.get("forms");
    for case in forms.get("areaRows").arr() {
        let value = case.get("value").str();
        let rows = text_area_rows(value, case.get("width").usize());
        let got: Vec<&str> = rows.into_iter().map(|row| &value[row]).collect();
        assert_eq!(got, strings(case.get("rows")), "{case:?}");
    }
    for case in forms.get("areaEdits").arr() {
        let mut state = TextEditState {
            value: case.get("value").str().into(),
            cursor: case.get("before").str().len(),
        };
        for step in case.get("steps").arr() {
            let k = key(step.get("key").str());
            let next = edit_text_area(&state, &k, case.get("width").usize());
            assert_eq!(next.is_some(), step.get("handled").bool(), "{step:?}");
            state = next.unwrap_or(state);
            assert_eq!(state.value, step.get("value").str(), "{step:?}");
            assert_eq!(&state.value[..state.cursor], step.get("before").str(), "{step:?}");
        }
    }
    for case in forms.get("insert").arr() {
        let state = TextEditState { value: "[]".into(), cursor: 1 };
        let out = insert_lines(&state, case.get("text").str());
        assert_eq!(out.value, case.get("value").str());
        assert_eq!(&out.value[..out.cursor], case.get("before").str());
    }
    for case in forms.get("areas").arr() {
        let options = TextAreaOptions {
            value: case.get("value").str().into(),
            cursor: Some(case.get("before").str().len()),
            placeholder: text(case, "placeholder"),
            focused: flag(case, "focused"),
            color: None,
        };
        check(case.get("result"), &format!("{options:?}"), |s| draw_text_area(s, &options));
    }
}

#[test]
fn scroll_areas() {
    let kit = fixture("kit");
    for case in kit.get("forms").get("scrollAreas").arr() {
        let want = case.get("options");
        let options = ScrollAreaOptions {
            offset: want.opt("offset").map_or(0, Json::usize),
            stick_to_end: flag(want, "stickToEnd"),
            scrollbar: want.opt("scrollbar").map_or(true, Json::bool),
            ..ScrollAreaOptions::text(strings(case.get("lines")))
        };
        check(case.get("result"), &format!("{want:?}"), |s| draw_scroll_area(s, &options));
    }
}

// ------------------------------------------------------------------ builder

#[test]
fn the_builder_draws_and_reaches_all_of_it() {
    let image = PixelImage { width: 1, height: 1, data: vec![255, 0, 0, 255] };
    let screen = render_to_screen(30, 40, "dark", |ui| {
        ui.slider(SliderOptions::new(40.0).label("vol"), "slider");
        ui.slider(SliderOptions { disabled: true, ..SliderOptions::new(1.0) }, "off");
        ui.choices(ChoicesOptions::new(["red", "blue"], ChoiceState::default()), "choices");
        ui.text_area(TextAreaOptions::new("a note"), "area");
        ui.markdown("# Title\n\n- **item**", ScrollAreaOptions::default(), "doc");
        ui.scroll_area(ScrollAreaOptions::text(["scrolled"]), "scroll");
        ui.pixels(|px| px.set(0.0, 0.0, Color::rgb(1, 2, 3)));
        ui.shader_at(1.0, |p| Color::rgb(p.x as u8, p.y as u8, p.time as u8));
        ui.image(&image);
    });
    for text in ["vol", "( ) red", "a note", "Title", "• item", "scrolled", "▀"] {
        assert!(screen.contains(text), "{text}\n{}", screen.text());
    }
    let ids: Vec<&str> = screen.regions.iter().map(|r| r.id.as_str()).collect();
    assert_eq!(ids, ["slider", "choices", "area", "doc", "scroll"]);
    assert_eq!(screen.focus_ids, ["slider", "off", "choices", "area"]);
}

#[test]
fn a_drag_belongs_to_where_it_started() {
    let region = |id: &str, y| HitRegion {
        id: id.into(),
        rect: Rect { x: 5, y, width: 10, height: 1 },
        header_rows: 0,
    };
    let regions = [region("a", 0), region("b", 1)];
    let mut pointer = PointerCapture::default();
    let mut send = |action, x, y| {
        let event = MouseEvent {
            action,
            button: MouseButton::Left,
            x,
            y,
            scroll: 0,
            ctrl: false,
            alt: false,
            shift: false,
        };
        pointer.dispatch(&regions, &event)
    };
    let dragged = |x, y, phase| Interaction::Dragged { id: "a".into(), x, y, phase };
    assert_eq!(
        send(MouseAction::Press, 7, 0),
        [Interaction::Clicked { id: "a".into(), x: 2, y: 0 }, dragged(2, 0, DragPhase::Start)]
    );
    assert_eq!(send(MouseAction::Drag, 1, 1), [dragged(-4, 1, DragPhase::Move)]);
    assert_eq!(send(MouseAction::Release, 9, 0), [dragged(4, 0, DragPhase::End)]);
    assert!(send(MouseAction::Drag, 9, 0).is_empty());
    assert!(send(MouseAction::Press, 0, 0).is_empty());
}
