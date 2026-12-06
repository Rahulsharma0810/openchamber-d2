// Public surface of the render layer (DESIGN.md §10 Task B).

export { createRenderer } from './engine';
export { sanitizeSvg } from './sanitize';
export type { SvgIssue } from './sanitize';
export { createViewport } from './viewport';
export { serializeSvg, exportSvg, exportPng, rasterizePng } from './export';
export type { ExportOptions } from './export';
export { mapDiagnostics } from './diagnostics';
export { locateKey } from './source-map';
export { applyHostTheme, applyHostReady, d2ThemeFor, prefersReducedMotion } from './theme';
export { renderService } from './service-render';
