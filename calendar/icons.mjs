// 类别图标：24×24 线性图标，描边取 currentColor，随各类别的配色变化。
// 这里只放纯数据与一个需要传入 document 的构造函数，方便在 node:test 里直接验证。

const SVG_NS = 'http://www.w3.org/2000/svg';

export const ICON_VIEW_BOX = '0 0 24 24';

// 每个类别一组 path 的 d 属性。
export const KIND_ICON_PATHS = {
  // 卡池：星标
  banner: ['M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1.1 5.9-5.3-2.9-5.3 2.9 1.1-5.9-4.3-4.1 5.9-.8z'],
  // 活动：旗帜
  event: ['M5 21V4', 'M5 4h12l-2.5 4 2.5 4H5'],
  // 总力战：准星
  raid: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M12 3v4', 'M12 17v4', 'M3 12h4', 'M17 12h4'],
  // 大决战：王冠
  grand: ['M3 8l4.5 4L12 4l4.5 8L21 8l-2 11H5z', 'M5 21h14'],
  // 制约解除作战：开锁
  frr: ['M5 11h14v9H5z', 'M8 11V7a4 4 0 017.6-1.7'],
};

/** 构造某个类别的图标节点；未知类别返回 null。 */
export function createKindIcon(document, kind) {
  const paths = KIND_ICON_PATHS[kind];
  if (!paths) return null;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', ICON_VIEW_BOX);
  svg.setAttribute('class', 'kind-icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const data of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}
