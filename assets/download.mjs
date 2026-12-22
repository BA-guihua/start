// Canvas 导出 PNG 与浏览器文件下载工具。

/** 将 Canvas 转为 PNG Blob。 */
export function canvasToPngBlob(canvas, errorMessage = '导出 PNG 图像失败') {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error(errorMessage));
    }, 'image/png');
  });
}

/** 通过临时 <a download> 触发浏览器下载，自动挂载并清理节点。 */
export function downloadUrl(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  (document.body || document.documentElement).append(link);
  link.click();
  link.remove();
}

/** 将 Blob 转为临时对象链接并触发下载，随后延迟释放。 */
export function downloadBlob(blob, filename, { revokeAfterMs = 60000 } = {}) {
  const url = URL.createObjectURL(blob);
  downloadUrl(url, filename);
  setTimeout(() => URL.revokeObjectURL(url), revokeAfterMs);
}
