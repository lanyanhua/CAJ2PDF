const form = document.getElementById("convert-form");
const fileInput = document.getElementById("caj-file");
const submitButton = document.getElementById("submit-button");
const fileSummary = document.getElementById("file-summary");
const fileCount = document.getElementById("file-count");
const fileSize = document.getElementById("file-size");
const fileList = document.getElementById("file-list");
const statusCard = document.getElementById("status-card");
const statusTag = document.getElementById("status-tag");
const statusText = document.getElementById("status-text");
const downloadLinks = document.getElementById("download-links");
const dropzone = document.getElementById("dropzone");

const blobUrls = [];

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function isCajFile(file) {
  return /\.caj$/i.test(file.name);
}

function filterCajFiles(fileList) {
  return Array.from(fileList || []).filter(isCajFile);
}

function setStatus(state, tag, text) {
  statusCard.dataset.state = state;
  statusTag.textContent = tag;
  statusText.textContent = text;
}

function clearDownloadLinks() {
  blobUrls.forEach((u) => URL.revokeObjectURL(u));
  blobUrls.length = 0;
  downloadLinks.innerHTML = "";
  downloadLinks.hidden = true;
}

function renderFileList(files) {
  fileList.innerHTML = "";
  if (!files.length) {
    fileList.hidden = true;
    return;
  }
  fileList.hidden = false;
  files.forEach((file) => {
    const li = document.createElement("li");
    li.textContent = `${file.name} · ${formatBytes(file.size)}`;
    fileList.appendChild(li);
  });
}

function updateFileInfo(files) {
  const list = filterCajFiles(files);
  if (!list.length) {
    fileSummary.hidden = true;
    fileList.hidden = true;
    fileCount.textContent = "0 个";
    fileSize.textContent = "-";
    fileList.innerHTML = "";
    return;
  }
  fileSummary.hidden = false;
  fileCount.textContent = `${list.length} 个`;
  const total = list.reduce((sum, f) => sum + f.size, 0);
  fileSize.textContent = formatBytes(total);
  renderFileList(list);
}

function applyFilesToInput(files) {
  const list = filterCajFiles(files);
  if (!list.length) {
    setStatus("error", "缺少 CAJ", "未找到 `.caj` 文件，请重新选择。");
    return;
  }
  const dataTransfer = new DataTransfer();
  list.forEach((f) => dataTransfer.items.add(f));
  fileInput.files = dataTransfer.files;
  updateFileInfo(fileInput.files);
  setStatus("idle", "文件已就绪", `已选 ${list.length} 个 CAJ，可以开始转换。`);
}

function updateInputFilesFromDrop(dataTransferFiles) {
  applyFilesToInput(dataTransferFiles);
}

fileInput.addEventListener("change", () => {
  applyFilesToInput(fileInput.files);
});

["dragenter", "dragover"].forEach((eventName) => {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.add("is-dragover");
  });
});

["dragleave", "drop"].forEach((eventName) => {
  dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropzone.classList.remove("is-dragover");
  });
});

dropzone.addEventListener("drop", (event) => {
  updateInputFilesFromDrop(event.dataTransfer.files);
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendDownloadLink(blob, downloadName) {
  const url = URL.createObjectURL(blob);
  blobUrls.push(url);
  const a = document.createElement("a");
  a.className = "secondary-button download-item";
  a.href = url;
  a.download = downloadName;
  a.textContent = `下载 ${downloadName}`;
  downloadLinks.appendChild(a);
  downloadLinks.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const files = filterCajFiles(fileInput.files);
  if (!files.length) {
    setStatus("error", "缺少文件", "请先选择至少一个 `.caj` 文件。");
    return;
  }

  submitButton.disabled = true;
  clearDownloadLinks();

  const total = files.length;
  let ok = 0;

  try {
    for (let i = 0; i < total; i += 1) {
      const file = files[i];
      setStatus("pending", "转换中", `正在处理 ${i + 1}/${total}：${file.name}`);

      const response = await fetch(`/convert?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
        },
        body: file,
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => null);
        const detail = errorBody?.error || `请求失败，状态码 ${response.status}`;
        throw new Error(`${file.name}：${detail}`);
      }

      const blob = await response.blob();
      const downloadName = file.name.replace(/\.[^.]+$/, "") + ".pdf";
      appendDownloadLink(blob, downloadName);

      const link = downloadLinks.querySelector("a:last-of-type");
      if (link) {
        link.click();
        await sleep(400);
      }

      ok += 1;
    }

    setStatus("success", "转换完成", `已成功转换 ${ok} 个文件为 PDF。若浏览器未全部自动下载，请使用下方链接。`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "未知错误";
    if (ok > 0) {
      setStatus(
        "error",
        "部分失败",
        `已完成 ${ok}/${total}。随后出错：${msg}`,
      );
    } else {
      setStatus("error", "转换失败", msg);
    }
  } finally {
    submitButton.disabled = false;
  }
});
