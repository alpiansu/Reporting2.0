<template>
  <div class="card batch-card">
    <div class="batch-header">
      <div>
        <h3 class="batch-title">Cetak Batch via CSV</h3>
        <p class="batch-subtitle">
          Proses banyak dokumen sekaligus (maks 200 baris per file). Untuk 1 dokumen, gunakan form di atas.
        </p>
      </div>
      <Button
        label="Unduh Template CSV"
        icon="pi pi-download"
        severity="secondary"
        outlined
        size="small"
        :disabled="isUploading"
        @click="downloadTemplate"
      />
    </div>

    <div class="batch-body">
      <!-- Pilih sumber data (per file, bukan per baris) -->
      <div class="source-row">
        <div class="source-row-top">
          <span class="source-label">Sumber data</span>
          <SelectButton v-model="source" :options="sourceOptions" optionLabel="label" optionValue="value"
            :disabled="isUploading" @change="onSourceChange" />
        </div>
        <small class="helper-text source-hint">
          {{ source === 'wrc'
            ? 'Kolom TANGGAL wajib (YYYY-MM-DD) — menentukan tabel harian WRC.'
            : 'Koneksi langsung ke DB toko (khusus superadmin). Kolom TANGGAL diabaikan.' }}
        </small>
      </div>

      <input ref="fileInput" type="file" accept=".csv" class="hidden-file-input" @change="onFileChosen" />

      <!-- Dropzone -->
      <div
        v-if="!preview"
        class="dropzone"
        :class="{ 'drag-over': dragOver }"
        @dragover.prevent="dragOver = true"
        @dragleave="dragOver = false"
        @drop.prevent="onDrop"
        @click="fileInput && fileInput.click()"
      >
        <i class="pi pi-cloud-upload drop-icon"></i>
        <p><strong>Pilih / drag file CSV</strong></p>
        <p class="drop-hint">Format: KDTK, BUKTI_NO, TANGGAL — maks 200 baris</p>
      </div>

      <!-- Preview + validasi -->
      <div v-else class="preview-panel">
        <div class="preview-summary">
          <div>
            <strong>{{ preview.file.name }}</strong>
            <span class="preview-count">{{ preview.rows.length }} baris</span>
          </div>
          <div class="preview-actions">
            <Button label="Batal" icon="pi pi-refresh" severity="secondary" outlined size="small" style="margin-right: 10px;"
              :disabled="isUploading" @click="cancelPreview" />
            <Button label="Proses Batch" icon="pi pi-print" size="small"
              :loading="isUploading"
              :disabled="preview.issues.length > 0 || previewInvalidRows > 0 || isUploading"
              @click="processBatch" />
          </div>
        </div>

        <div v-if="preview.issues.length === 0 && previewInvalidRows === 0" class="preview-valid">
          <i class="pi pi-check-circle"></i>
          File valid — siap diproses.
        </div>
        <div v-else class="preview-invalid">
          <div class="invalid-note">
            <i class="pi pi-exclamation-triangle"></i>
            Perbaiki file CSV lalu upload ulang (proses tidak bisa dilanjutkan):
            <template v-if="previewInvalidRows > 0">{{ previewInvalidRows }} baris bermasalah.</template>
          </div>
          <ul v-if="preview.issues.length">
            <li v-for="(issue, i) in preview.issues" :key="i">{{ issue }}</li>
          </ul>
        </div>

        <DataTable :value="preview.rows" :scrollable="true" scrollHeight="260px" stripedRows size="small"
          :paginator="true" :rows="10" :rowsPerPageOptions="[10, 20, 50]"
          class="preview-table">
          <Column field="line" header="Baris" style="width:60px" />
          <Column field="KDTK" header="KDTK" />
          <Column field="BUKTI_NO" header="BUKTI_NO" />
          <Column field="TANGGAL" header="TANGGAL" />
          <Column>
            <template #body="{ data }">
              <Badge v-if="data.issue" severity="danger" :value="data.issue" />
              <span v-else class="row-ok">OK</span>
            </template>
          </Column>
        </DataTable>
      </div>

      <!-- Hasil batch -->
      <div v-if="batchResult" class="result-panel">
        <div class="result-line">
          <i :class="batchResult.failed === 0 ? 'pi pi-check-circle' : 'pi pi-exclamation-circle'"></i>
          Batch selesai: <strong>{{ batchResult.success }}</strong> sukses dari
          <strong>{{ batchResult.total }}</strong> ({{ batchResult.failed }} gagal).
        </div>
        <div v-if="batchResult.failures?.length" class="result-failures">
          <div class="failures-title">Detail kegagalan (juga tersedia di Riwayat_Batch.csv dalam ZIP):</div>
          <DataTable :value="batchResult.failures" :scrollable="true" scrollHeight="200px" stripedRows size="small"
            :paginator="true" :rows="10">
            <Column field="line" header="Baris" style="width:60px" />
            <Column field="kdtk" header="KDTK" />
            <Column field="buktiNo" header="BUKTI_NO" />
            <Column field="reason" header="Alasan" />
          </DataTable>
        </div>
        <div class="result-actions">
          <Button label="Download ZIP" icon="pi pi-download" size="small" @click="downloadZip" />
        </div>
      </div>

      <!-- Timer proses -->
      <div v-if="isUploading" class="uploading-note">
        <i class="pi pi-spinner pi-spin"></i>
        Memproses batch... {{ elapsedLabel }} — jangan tutup halaman.
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onBeforeUnmount } from 'vue';
import * as XLSX from 'xlsx';
import SelectButton from 'primevue/selectbutton';
import Button from 'primevue/button';
import Badge from 'primevue/badge';
import DataTable from 'primevue/datatable';
import Column from 'primevue/column';
import cetakBpbService from '@/services/cetak-bpb.service';
import cetakNrbService from '@/services/cetak-nrb.service';
import { useAuthStore } from '@/stores';
import { useToastService } from '@/utils/toast';

const props = defineProps({
  docType: { type: String, default: 'bpb' }, // 'bpb' | 'nrb'
});

const toast = useToastService();
const authStore = useAuthStore();
const isSuperAdmin = computed(() => authStore.user?.role === 'superadmin');

const service = props.docType === 'nrb' ? cetakNrbService : cetakBpbService;
const sourceOptions = computed(() => {
  const opts = [{ label: 'WRC', value: 'wrc' }];
  if (isSuperAdmin.value) opts.unshift({ label: 'Toko', value: 'store' });
  return opts;
});

const source = ref('wrc');
const dragOver = ref(false);
const fileInput = ref(null);
const preview = ref(null);
const batchResult = ref(null);
const isUploading = ref(false);
const elapsedSec = ref(0);
let timer = null;

const elapsedLabel = computed(() => {
  const s = elapsedSec.value;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
});

const readFileAsText = (file) => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      let text = reader.result;
      if (typeof text === "string" && text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
      resolve(text);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, "UTF-8");
  });
};

const onFileChosen = (e) => {
  const file = e.target.files?.[0];
  if (file) validateAndPreview(file);
  e.target.value = "";
};

const onDrop = (e) => {
  dragOver.value = false;
  const file = e.dataTransfer.files?.[0];
  if (file) validateAndPreview(file);
};

/** Preview + validasi sisi client (hard stop); backend tetap memvalidasi ulang. */
const validateAndPreview = async (file) => {
  if (!file.name.toLowerCase().endsWith(".csv")) {
    toast.showError("Error", "File harus berformat .csv");
    return;
  }
  batchResult.value = null;
  try {
    const text = await readFileAsText(file);
    const wb = XLSX.read(text, { type: "string", raw: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows2d = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
    const header = (rows2d[0] || []).map((h) => String(h ?? "").trim().toUpperCase());

    const issues = [];
    if (!header.includes("KDTK")) issues.push("Kolom KDTK tidak ada di header file");
    if (!header.includes("BUKTI_NO")) issues.push("Kolom BUKTI_NO tidak ada di header file");
    if (source.value === "wrc" && !header.includes("TANGGAL")) {
      issues.push("Kolom TANGGAL wajib untuk sumber WRC");
    }
    if (issues.length) {
      preview.value = { file, rows: [], issues };
      return;
    }

    const iK = header.indexOf("KDTK");
    const iB = header.indexOf("BUKTI_NO");
    const iT = header.indexOf("TANGGAL");

    const dataRows = [];
    const seen = new Map();
    for (let i = 1; i < rows2d.length; i++) {
      const row = rows2d[i];
      const line = i + 1;
      const kdtk = String(row[iK] ?? "").trim().toUpperCase();
      const buktiNo = String(row[iB] ?? "").trim();
      const tanggal = String(row[iT] ?? "").trim();
      if (!kdtk && !buktiNo && !tanggal) continue; // baris kosong

      let issue = null;
      if (!kdtk) issue = "KDTK kosong";
      else if (!buktiNo) issue = "BUKTI_NO kosong";
      else if (source.value === "wrc" && !/^\d{4}-\d{2}-\d{2}$/.test(tanggal)) {
        issue = "TANGGAL harus format YYYY-MM-DD";
      }
      if (!issue) {
        const key = `${kdtk}|${buktiNo}`;
        if (seen.has(key)) issue = `Duplikat baris ${seen.get(key)}`;
        else seen.set(key, line);
      }
      dataRows.push({ line, KDTK: kdtk, BUKTI_NO: buktiNo, TANGGAL: tanggal, issue });
    }

    if (dataRows.length > 200) {
      issues.push(`Maksimal 200 baris per file (ditemukan ${dataRows.length}). Pecah data menjadi beberapa file CSV.`);
    }
    preview.value = { file, rows: dataRows, issues };
  } catch (err) {
    console.error("Gagal membaca CSV:", err);
    toast.showError("Error", "Gagal membaca file CSV");
  }
};

const previewInvalidRows = computed(() =>
  preview.value ? preview.value.rows.filter((r) => r.issue).length : 0,
);

const onSourceChange = () => {
  // Ubah sumber membatalkan hasil validasi baris (aturan TANGGAL berbeda)
  if (preview.value) cancelPreview();
  if (batchResult.value) batchResult.value = null;
};

const cancelPreview = () => {
  preview.value = null;
  batchResult.value = null;
  if (fileInput.value) fileInput.value.value = "";
};

const downloadTemplate = async () => {
  try {
    await service.downloadTemplate();
    toast.showSuccess("Sukses", "Template CSV berhasil diunduh");
  } catch (err) {
    toast.showError("Error", err.message || "Gagal mengunduh template");
  }
};

const processBatch = async () => {
  if (!preview.value || preview.value.issues.length > 0 || previewInvalidRows.value > 0 || isUploading.value) return;
  isUploading.value = true;
  batchResult.value = null;
  elapsedSec.value = 0;
  timer = setInterval(() => elapsedSec.value++, 1000);
  try {
    const res = await service[props.docType === "nrb" ? "processBatchCetakNrb" : "processBatchCetakBpb"](
      preview.value.file,
      source.value,
    );
    batchResult.value = res.data?.data || res.data;
    toast.showSuccess(
      "Batch selesai",
      `${batchResult.value.success} dari ${batchResult.value.total} dokumen berhasil dicetak`,
    );
  } catch (err) {
    toast.showError("Error", err.response?.data?.message || err.message || "Gagal memproses batch");
  } finally {
    clearInterval(timer);
    isUploading.value = false;
  }
};

const downloadZip = async () => {
  try {
    await service.downloadBatch(batchResult.value.fileName);
    toast.showSuccess("Sukses", "ZIP berhasil diunduh");
  } catch (err) {
    toast.showError("Error", err.message || "Gagal mengunduh ZIP");
  }
};

onBeforeUnmount(() => clearInterval(timer));
</script>

<style scoped>
.batch-card {
  padding: 1.25rem 1.5rem;
  background: var(--surface-card, #ffffff);
  border-radius: 10px;
  border: 1px solid var(--surface-border, #e2e8f0);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
}
.batch-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  margin-bottom: 1.25rem;
}
.batch-title { font-size: 1.05rem; font-weight: 600; }
.batch-subtitle { color: var(--text-color-secondary, #64748b); font-size: 0.82rem; margin: 0.2rem 0 0; }
.batch-body {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.source-row { display: flex; flex-direction: column; gap: 0.4rem; }
.source-row-top { display: flex; align-items: center; gap: 0.75rem; }
.source-label { font-weight: 600; font-size: 0.85rem; }
.helper-text { color: var(--text-color-secondary, #64748b); font-size: 0.75rem; }
.source-hint { margin: 0; }
.hidden-file-input { display: none; }
.dropzone {
  border: 2px dashed var(--p-primary-400, #3b82f6);
  border-radius: 0.5rem;
  padding: 1.75rem;
  text-align: center;
  cursor: pointer;
  transition: background 0.2s;
}
.dropzone:hover, .dropzone.drag-over { background: rgba(59, 130, 246, 0.08); }
.drop-icon { font-size: 1.8rem; color: var(--p-primary-500, #3b82f6); }
.drop-hint { color: var(--text-color-secondary, #64748b); font-size: 0.75rem; margin: 0.4rem 0 0; }
.preview-panel {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.preview-summary {
  display: flex; justify-content: space-between; align-items: center;
  gap: 1rem; flex-wrap: wrap;
}
.preview-count {
  margin-left: 0.5rem; font-size: 0.8rem;
  background: rgba(59, 130, 246, 0.12); padding: 0.1rem 0.5rem; border-radius: 999px;
}
.preview-valid {
  color: #16a34a; font-size: 0.85rem;
  display: flex; align-items: center; gap: 0.4rem;
}
.preview-invalid {
  background: rgba(239, 68, 68, 0.08); border: 1px solid rgba(239, 68, 68, 0.35);
  border-radius: 0.5rem; padding: 0.6rem 0.8rem; font-size: 0.8rem;
}
.invalid-note { display: flex; align-items: center; gap: 0.4rem; }
.preview-invalid ul { margin: 0.5rem 0 0 1.2rem; padding: 0; line-height: 1.5; }
.preview-table { margin-top: 0.25rem; }
.row-ok { color: #16a34a; font-size: 0.75rem; }
.result-panel {
  background: rgba(148, 163, 184, 0.08);
  border: 1px solid var(--surface-border, #e2e8f0);
  border-radius: 0.5rem;
  padding: 0.9rem 1rem;
  display: flex; flex-direction: column; gap: 0.5rem;
}
.result-line { font-size: 0.9rem; display: flex; align-items: center; gap: 0.4rem; }
.result-failures .failures-title { font-size: 0.78rem; color: var(--text-color-secondary, #64748b); margin-bottom: 0.4rem; }
.result-actions { margin-top: 0.25rem; }
.uploading-note {
  font-size: 0.85rem; color: var(--p-primary-500, #3b82f6);
  display: flex; align-items: center; gap: 0.4rem;
}
@media (max-width: 768px) {
  .batch-card { padding: 1rem; }
}
</style>
