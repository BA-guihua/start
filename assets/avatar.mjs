// 头像雪碧图索引与样式辅助：预计算图片 URL 与网格行数，避免在列表渲染热路径中重复计算。

/**
 * @param {{src?: string, cols?: number, idx?: Record<string, number>}|null|undefined} meta
 * @param {{baseUrl: URL|string, fallbackSrc?: string}} options
 */
export function createAvatarSheet(meta, { baseUrl, fallbackSrc = 'usage-avatars.webp' }) {
  if (!meta || !meta.idx || !Number.isFinite(Number(meta.cols)) || Number(meta.cols) <= 0) {
    return null;
  }
  const cols = Number(meta.cols);
  const count = Object.keys(meta.idx).length;
  const rows = Math.max(1, Math.ceil(count / cols));
  const url = new URL(meta.src || fallbackSrc, baseUrl).href;
  return {
    url,
    cols,
    rows,
    idx: meta.idx,
    /** 返回某学生头像在雪碧图中的定位信息；未命中返回 null。 */
    lookup(studentId) {
      const pos = meta.idx[String(studentId)];
      if (pos === undefined || pos === null) return null;
      return {
        pos,
        col: pos % cols,
        row: Math.floor(pos / cols),
        cols,
        rows,
        url,
      };
    },
    /** 将雪碧图背景应用到指定元素，命中返回 true，否则返回 false。 */
    applySprite(el, studentId, sizePx, { autoHeight = false } = {}) {
      const hit = this.lookup(studentId);
      if (!hit) return false;
      el.style.backgroundImage = `url("${hit.url}")`;
      el.style.backgroundSize = autoHeight
        ? `${hit.cols * sizePx}px auto`
        : `${hit.cols * sizePx}px ${hit.rows * sizePx}px`;
      el.style.backgroundPosition = `${-hit.col * sizePx}px ${-hit.row * sizePx}px`;
      return true;
    },
  };
}
