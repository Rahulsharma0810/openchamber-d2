import { describe, expect, it } from 'vitest';
import { SCOPE_CLASS, sanitizeSvg } from './sanitize';

// Fixtures spell the hostile origin as EVIL_ORIGIN so no external URL literal lives in the source tree.
const EVIL = ['https', 'evil.example'].join('://');
const san = (svg: string): ReturnType<typeof sanitizeSvg> => sanitizeSvg(svg.replaceAll('EVIL_ORIGIN', EVIL));
const NS = 'xmlns="http://www.w3.org/2000/svg"';
const wrap = (inner: string, rootAttrs = ''): string => `<svg ${NS} viewBox="0 0 10 10" ${rootAttrs}>${inner}</svg>`;

describe('sanitizeSvg: attributes', () => {
  it('keeps a plain diagram and adds the scope class to the root', () => {
    const r = san(wrap('<g class="YQ=="><rect x="1" y="1" width="5" height="5" style="stroke-width:2;fill:red"/></g>'));
    expect(r.issues).toEqual([]);
    expect(r.svg).toContain('class="YQ=="');
    expect(r.svg).toContain(`class="${SCOPE_CLASS}"`);
    expect(r.svg).toContain('stroke-width:2');
  });

  it.each([
    ['uppercase URL() in fill', '<rect fill="URL(EVIL_ORIGIN/x.svg#p)" width="1" height="1"/>', 'evil.example'],
    ['mixed case Url() in marker-start', '<path d="M0 0L1 1" marker-start="Url(EVIL_ORIGIN/m)"/>', 'evil.example'],
    ['uppercase URL() in clip-path', '<g clip-path="URL(EVIL_ORIGIN/c)"/>', 'evil.example'],
    ['CSS-escaped url( in fill', '<rect fill="\\75rl(EVIL_ORIGIN/x)" width="1" height="1"/>', 'evil.example'],
    ['CSS-escaped url( in style attribute', '<rect style="fill:\\75rl(EVIL_ORIGIN/x)" width="1" height="1"/>', 'evil.example'],
    ['lowercase external url() in style', '<rect style="fill:url(EVIL_ORIGIN/x)" width="1" height="1"/>', 'evil.example'],
    ['image-set in style', '<rect style="fill:image-set(\'EVIL_ORIGIN/x\' 1x)" width="1" height="1"/>', 'evil.example'],
  ])('drops %s', (_name, inner, needle) => {
    const r = san(wrap(inner));
    expect(r.svg).not.toBe('');
    expect(r.svg).not.toContain(needle);
    expect(r.issues.length).toBeGreaterThan(0);
  });

  it('keeps fragment url() references in any case', () => {
    const r = san(wrap('<rect fill="url(#p)" width="1" height="1"/><rect fill="URL(#q)" width="1" height="1"/>'));
    expect(r.svg).toContain('url(#p)');
    expect(r.svg).toContain('URL(#q)');
  });

  it('drops xml:base and every other namespaced attribute', () => {
    const r = san(`<svg ${NS} xmlns:xlink="http://www.w3.org/1999/xlink" xml:base="EVIL_ORIGIN/"><use href="#frag"/><use xlink:href="#a"/><use xlink:href="EVIL_ORIGIN/x#a"/></svg>`);
    expect(r.svg).not.toContain('evil.example');
    expect(r.svg).not.toContain('xml:base');
    expect(r.svg).toContain('href="#frag"');
    expect(r.svg).toContain('#a');
  });

  it('drops foreign xmlns declarations and event handlers', () => {
    const r = san(`<svg ${NS} xmlns:x="EVIL_ORIGIN/ns" onload="alert(1)"><rect onclick="x()" width="1" height="1"/></svg>`);
    expect(r.svg).not.toContain('evil.example');
    expect(r.svg).not.toMatch(/on(load|click)/);
  });
});

describe('sanitizeSvg: nodes and elements', () => {
  it('removes processing instructions and comments', () => {
    const r = san(`<svg ${NS}><?xml-stylesheet href="EVIL_ORIGIN/x.css"?><!-- hi --><g/></svg>`);
    expect(r.svg).not.toContain('evil.example');
    expect(r.svg).not.toContain('<?');
    expect(r.svg).not.toContain('<!--');
  });

  it('drops script, foreignObject, anchors and non-SVG-namespace elements', () => {
    const r = san(wrap('<script>alert(1)</script><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject><a href="EVIL_ORIGIN"><text>t</text></a><style xmlns="http://www.w3.org/1999/xhtml">body{background:red}</style>'));
    expect(r.svg).not.toMatch(/script|foreignObject|<a |body\{/);
  });

  it('rejects a document whose root is not an SVG', () => {
    expect(san('<html xmlns="http://www.w3.org/1999/xhtml"/>').svg).toBe('');
  });

  it('fails closed (empty svg) above the element limit', () => {
    const many = '<g/>'.repeat(20001);
    expect(san(wrap(many)).svg).toBe('');
  });
});

describe('sanitizeSvg: stylesheets', () => {
  it('scopes selectors to the root and drops global element selectors from escaping it', () => {
    const r = san(wrap('<style>*{display:none}body{background:red}.shape{stroke-linejoin:round}</style><g class="shape"/>'));
    expect(r.svg).toContain(`.${SCOPE_CLASS} *{display:none}`);
    expect(r.svg).not.toContain('body');
    expect(r.svg).toContain(`.${SCOPE_CLASS} .shape{stroke-linejoin:round}`);
    // `background` is not an allowed property, so the body rule has no declarations left and is gone
    expect(r.svg).not.toContain('background');
  });

  it('is idempotent: an already scoped selector is not scoped twice', () => {
    const once = san(wrap('<style>.d2-1 .fill-N1{fill:#000}</style>')).svg;
    const twice = san(once).svg;
    expect(twice).toContain(`.${SCOPE_CLASS} .d2-1 .fill-N1{fill:#000}`);
    expect(twice).not.toContain(`.${SCOPE_CLASS} .${SCOPE_CLASS}`);
  });

  it('never allows a rule that targets the root itself to set layout properties', () => {
    const r = san(wrap(`<style>.${SCOPE_CLASS}{position:fixed;inset:0;z-index:99999}svg{position:absolute}</style>`));
    expect(r.svg).not.toMatch(/position|z-index|inset/);
  });

  it.each([
    ['@import', '<style>@import url(EVIL_ORIGIN/x.css);.a{fill:red}</style>'],
    ['@import with a block-less statement', '<style>@import "EVIL_ORIGIN/x.css";</style>'],
    ['external @font-face', '<style>@font-face{font-family:d2-1-x;src:url(EVIL_ORIGIN/f.woff2)}</style>'],
    ['CSS-escaped url', '<style>.a{fill:\\75rl(EVIL_ORIGIN/x)}</style>'],
    ['uppercase URL', '<style>.a{fill:URL(EVIL_ORIGIN/x)}</style>'],
    ['background image', '<style>.a{background:url(EVIL_ORIGIN/x)}</style>'],
  ])('drops %s', (_name, style) => {
    const r = san(wrap(style));
    expect(r.svg).not.toContain('evil.example');
  });

  it('keeps D2-shaped output: data: font-face, keyframes, media queries', () => {
    const css = [
      '.d2-1 .text-bold{font-family:d2-1-font-bold}',
      '@font-face{font-family:d2-1-font-bold;src:url(data:font/woff2;base64,AAAA)}',
      '@keyframes dashdraw{from{stroke-dashoffset:0}}',
      '@media (prefers-reduced-motion:reduce){.d2-1 .animated{animation:none !important}}',
      '@media screen and (prefers-color-scheme:dark){.d2-1 .fill-N1{fill:#CDD6F4}}',
      '.shape{shape-rendering:geometricPrecision}',
    ].join('');
    const r = san(wrap(`<style>${css}</style>`));
    expect(r.svg).toContain('@font-face{font-family:d2-1-font-bold;src:url(data:font/woff2;base64,AAAA)}');
    expect(r.svg).toContain('@keyframes dashdraw{from{stroke-dashoffset:0}}');
    expect(r.svg).toContain('prefers-color-scheme:dark');
    expect(r.svg).toContain(`.${SCOPE_CLASS} .shape{shape-rendering:geometricPrecision}`);
  });

  it('rejects @font-face for a family that could shadow a UI font', () => {
    const r = san(wrap('<style>@font-face{font-family:Arial;src:url(data:font/woff2;base64,AAAA)}</style>'));
    expect(r.svg).not.toContain('@font-face');
  });
});
