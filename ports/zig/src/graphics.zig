//! Sub-cell graphics: a Braille pixel canvas, block-element ramps, and the
//! plotting primitives built on them.

pub const blocks = @import("graphics/blocks.zig");
pub const braille = @import("graphics/braille.zig");
pub const canvas_mod = @import("graphics/canvas.zig");
pub const world = @import("graphics/world.zig");
pub const world_data = @import("graphics/world_data.zig");
pub const chart_mod = @import("graphics/chart.zig");
pub const pixels = @import("graphics/pixels.zig");
pub const plot_mod = @import("graphics/plot.zig");

pub const BrailleCanvas = braille.BrailleCanvas;
pub const FillMode = blocks.FillMode;
pub const Point = braille.Point;

pub const Box = pixels.Box;
pub const Hit = pixels.Hit;
pub const PaletteColor = pixels.PaletteColor;
pub const PixelCanvas = pixels.PixelCanvas;
pub const PixelImage = pixels.PixelImage;
pub const Shader = pixels.Shader;
pub const ShaderPoint = pixels.ShaderPoint;
pub const Sprite = pixels.Sprite;
pub const Tile = pixels.Tile;
pub const Tilemap = pixels.Tilemap;
pub const createSprite = pixels.createSprite;
pub const drawPixels = pixels.drawPixels;
pub const drawShader = pixels.drawShader;
pub const drawSprite = pixels.drawSprite;
pub const overlaps = pixels.overlaps;

pub const bestMode = blocks.bestMode;
pub const clamp01 = blocks.clamp01;
pub const horizontalGlyph = blocks.horizontalGlyph;
pub const shadeGlyph = blocks.shadeGlyph;
pub const verticalGlyph = blocks.verticalGlyph;

pub const BarOptions = plot_mod.BarOptions;
pub const BarStyle = plot_mod.BarStyle;
pub const DonutOptions = plot_mod.DonutOptions;
pub const DonutSegment = plot_mod.DonutSegment;
pub const GaugeOptions = plot_mod.GaugeOptions;
pub const HistogramOptions = plot_mod.HistogramOptions;
pub const PlotOptions = plot_mod.PlotOptions;
pub const Series = plot_mod.Series;
pub const SparklineOptions = plot_mod.SparklineOptions;

pub const bar = plot_mod.bar;
pub const blitFlat = plot_mod.blitFlat;
pub const blitRamp = plot_mod.blitRamp;
pub const donut = plot_mod.donut;
pub const gauge = plot_mod.gauge;
pub const histogram = plot_mod.histogram;
pub const plot = plot_mod.plot;
pub const Bounds = canvas_mod.Bounds;
pub const CountryOutline = world_data.CountryOutline;
pub const WORLD_COUNTRIES = world_data.WORLD_COUNTRIES;
pub const countryAt = world.countryAt;
pub const findCountry = world.findCountry;
pub const countryBounds = world.countryBounds;
pub const degreesAt = world.degreesAt;
pub const worldShapes = world.worldShapes;
pub const CanvasOptions = canvas_mod.CanvasOptions;
pub const Shape = canvas_mod.Shape;
pub const ShapeKind = canvas_mod.ShapeKind;
pub const drawCanvas = canvas_mod.drawCanvas;
pub const canvasProjection = canvas_mod.projection;
pub const AxisOptions = chart_mod.AxisOptions;
pub const ChartPlotOptions = chart_mod.ChartPlotOptions;
pub const ChartSeries = chart_mod.ChartSeries;
pub const Domain = chart_mod.Domain;
pub const MarkType = chart_mod.MarkType;
pub const domainOf = chart_mod.domainOf;
pub const plotPoints = chart_mod.plotPoints;
pub const sparkline = plot_mod.sparkline;
pub const tail = plot_mod.tail;
