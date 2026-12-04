import logoSvg from '../../../images/logo.svg?raw';

const TOP_FACE = '#FFFFFF';

// The site logo, as drawn on the white page. Its top face is left
// transparent, so it gets a white fill here: traffic lines run behind the
// cube and would otherwise show through it.
export function logoForLightPanel() {
  const doc = new DOMParser().parseFromString(logoSvg, 'image/svg+xml');
  const svg = doc.documentElement;
  svg.removeAttribute('class');
  svg.setAttribute('width', '160');
  svg.setAttribute('height', '204');
  const group = svg.querySelector("g[id='Group']");
  const top = doc.createElementNS('http://www.w3.org/2000/svg', 'polygon');
  top.setAttribute('points', '0 20 40 0 80 20 40 40');
  top.setAttribute('fill', TOP_FACE);
  group.insertBefore(top, group.firstChild);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    new XMLSerializer().serializeToString(svg)
  )}`;
  return img;
}
