import api from "./api";

const fixedPattern = "cetak-nrb";

function triggerBlobDownload(blob, filename) {
  const url = window.URL.createObjectURL(new Blob([blob]));
  const link = document.createElement("a");
  link.href = url;
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

const cetakNrbService = {
  processCetakNrb: async (data) => {
    const response = await api.post(`${fixedPattern}/process`, data, {
      responseType: "blob",
    });
    return response;
  },

  /** Batch via CSV: upload multipart (file + source), 30 menit (batch tanpa cap). */
  processBatchCetakNrb: async (file, source) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("source", source);
    return api.post(`${fixedPattern}/process-batch`, formData, {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 30 * 60 * 1000,
    });
  },

  downloadTemplate: async () => {
    const res = await api.get(`${fixedPattern}/template`, { responseType: "blob" });
    triggerBlobDownload(res.data, "template_cetak_nrb.csv");
  },

  downloadBatch: async (fileName) => {
    const res = await api.get(`${fixedPattern}/download/${encodeURIComponent(fileName)}`, {
      responseType: "blob",
      timeout: 60 * 1000,
    });
    triggerBlobDownload(res.data, fileName);
  },
};

export default cetakNrbService;
