<template>
  <Dialog
    :visible="visible"
    modal
    :style="{ width: '95vw', maxWidth: '980px' }"
    :closable="!checking && !saving"
    class="manual-check-dialog"
    @update:visible="val => $emit('update:visible', val)"
    @show="handleOpen"
  >
    <!-- ── Header (seragam dengan DetailDialog) ── -->
    <template #header>
      <div class="mc-header">
        <div class="mc-header__left">
          <div class="mc-icon-wrap">
            <i class="pi pi-server text-xl"></i>
          </div>
          <div>
            <div class="mc-title">Cek Data Fisik Mandiri</div>
            <div class="mc-subtitle">
              <strong>{{ cabangName }}</strong>
              <span class="font-mono"> — {{ cabang }}</span>
            </div>
          </div>
        </div>
        <div v-if="lastSuccessAt" class="mc-last-sync">
          <i class="pi pi-check-circle"></i>
          <span>Terakhir sukses: {{ lastSuccessAt }}</span>
        </div>
      </div>
    </template>

    <div class="mc-body">
      <!-- ── Panel Konfigurasi ── -->
      <section class="mc-panel">
        <!-- Baris 1: Target Audit + Metode (Segmented Controls) -->
        <div class="mc-top-bar">
          <div class="mc-field">
            <label class="mc-label">Jenis Data</label>
            <div class="mc-segmented" role="group" aria-label="Jenis Data">
              <button
                v-for="opt in typeOptions"
                :key="opt.value"
                type="button"
                class="mc-segmented__btn"
                :class="{ 'is-active': form.type === opt.value }"
                @click="selectType(opt.value)"
              >
                <i :class="opt.icon"></i>
                <span>{{ opt.label }}</span>
              </button>
            </div>
          </div>

          <div class="mc-field mc-field--periode">
            <label class="mc-label" for="mc-periode">Periode</label>
            <DatePicker
              inputId="mc-periode"
              v-model="periodeDate"
              view="month"
              dateFormat="yy-mm"
              :maxDate="maxMonthDate"
              :manualInput="false"
              showIcon
              iconDisplay="input"
              placeholder="Pilih bulan"
              class="mc-datepicker"
            />
          </div>

          <div class="mc-field">
            <label class="mc-label">Metode Koneksi</label>
            <div class="mc-segmented" role="group" aria-label="Metode Koneksi">
              <button
                v-for="opt in methodOptions"
                :key="opt.value"
                type="button"
                class="mc-segmented__btn"
                :class="{ 'is-active': form.method === opt.value }"
                @click="selectMethod(opt.value)"
              >
                <i :class="opt.icon"></i>
                <span>{{ opt.label }}</span>
              </button>
            </div>
          </div>

          <div v-if="form.method === 'SSH'" class="mc-field mc-field--os">
            <label class="mc-label" for="mc-os">OS Server</label>
            <Dropdown id="mc-os" v-model="form.os" :options="osOptions" class="mc-dropdown" />
          </div>
        </div>

        <!-- Baris 2: Kredensial Server -->
        <div class="mc-grid">
          <div class="mc-field mc-col-4">
            <label class="mc-label" for="mc-host">Host / IP Server</label>
            <InputText id="mc-host" v-model="form.host" placeholder="192.168.x.x" class="mc-input font-mono" />
          </div>
          <div class="mc-field mc-col-2">
            <label class="mc-label" for="mc-port">Port</label>
            <InputText id="mc-port" v-model.number="form.port" type="number" class="mc-input font-mono" />
          </div>
          <div class="mc-field mc-col-3">
            <label class="mc-label" for="mc-user">Username</label>
            <InputText id="mc-user" v-model="form.username" placeholder="user" class="mc-input" />
          </div>
          <div class="mc-field mc-col-3">
            <label class="mc-label" for="mc-pass">
              Password
              <span v-if="hasSavedPassword" class="mc-saved-tag">Tersimpan</span>
            </label>
            <div class="mc-password-wrap">
              <InputText
                id="mc-pass"
                v-model="form.password"
                :type="showPassword ? 'text' : 'password'"
                :placeholder="hasSavedPassword ? 'Kosongkan jika tetap' : 'Masukkan password'"
                class="mc-input mc-input--with-icon"
              />
              <button
                type="button"
                class="mc-eye-btn"
                :aria-label="showPassword ? 'Sembunyikan password' : 'Lihat password'"
                @click="showPassword = !showPassword"
              >
                <i :class="showPassword ? 'pi pi-eye-slash' : 'pi pi-eye'"></i>
              </button>
            </div>
          </div>

          <!-- Penegasan Sumber Path (Khusus Windows SSH: Lokal vs Mounting External SMB) -->
          <div v-if="form.method === 'SSH' && form.os === 'WINDOWS'" class="mc-field mc-col-12">
            <label class="mc-label">Sumber Folder Backup (Windows SSH)</label>
            <div class="mc-segmented" role="group" aria-label="Sumber Folder Backup">
              <button
                type="button"
                class="mc-segmented__btn"
                :class="{ 'is-active': !form.useSmb }"
                @click="form.useSmb = false"
              >
                <i class="pi pi-hdd"></i>
                <span>Drive Lokal Server</span>
              </button>
              <button
                type="button"
                class="mc-segmented__btn"
                :class="{ 'is-active': form.useSmb }"
                @click="form.useSmb = true"
              >
                <i class="pi pi-folder-open"></i>
                <span>Mounting External (SMB)</span>
              </button>
            </div>
          </div>

          <div v-if="!(form.method === 'SSH' && form.os === 'WINDOWS' && form.useSmb)" class="mc-field mc-col-12">
            <label class="mc-label" for="mc-path">Path Folder Backup ({{ form.type }})</label>
            <InputText
              id="mc-path"
              v-model="form.path"
              :placeholder="pathPlaceholder"
              class="mc-input font-mono"
            />
          </div>
        </div>

        <!-- Baris 3: Mounting External SMB (Hanya muncul saat toggle SMB aktif) -->
        <div v-if="form.method === 'SSH' && form.os === 'WINDOWS' && form.useSmb" class="mc-smb-box">
          <div class="mc-smb-header">
            <span class="mc-smb-toggle__left">
              <i class="pi pi-folder-open text-primary"></i>
              <span>Konfigurasi Mounting External / SMB Share</span>
            </span>
            <Badge value="Mode SMB Aktif" severity="info" />
          </div>

          <div class="mc-grid mc-smb-fields">
            <div class="mc-field mc-col-6">
              <label class="mc-label" for="mc-smb-path">SMB / UNC Path</label>
              <InputText
                id="mc-smb-path"
                v-model="form.smbPath"
                placeholder="\\192.168.x.x\backup\2026\9"
                class="mc-input font-mono"
              />
            </div>
            <div class="mc-field mc-col-3">
              <label class="mc-label" for="mc-smb-user">SMB Username</label>
              <InputText id="mc-smb-user" v-model="form.smbUsername" placeholder="Opsional" class="mc-input" />
            </div>
            <div class="mc-field mc-col-3">
              <label class="mc-label" for="mc-smb-pass">
                SMB Password
                <span v-if="hasSavedSmbPassword" class="mc-saved-tag">Tersimpan</span>
              </label>
              <InputText
                id="mc-smb-pass"
                v-model="form.smbPassword"
                type="password"
                :placeholder="hasSavedSmbPassword ? 'Kosongkan jika tetap' : 'Opsional'"
                class="mc-input"
              />
            </div>
          </div>
        </div>

        <div class="mc-panel__actions">
          <span class="mc-hint">
            <i class="pi pi-info-circle"></i>
            Kredensial otomatis tersimpan setelah pengecekan berhasil.
          </span>
          <Button
            label="Proses / Cek Data"
            icon="pi pi-search"
            class="mc-action-btn"
            :loading="checking"
            :disabled="loadingConfig || saving"
            @click="runPreview"
          />
        </div>
      </section>

      <!-- ── Loading / Empty / Preview Results ── -->
      <div v-if="checking" class="mc-state-box">
        <i class="pi pi-spin pi-spinner text-2xl text-primary"></i>
        <div>
          <div class="font-semibold">Memindai file fisik di {{ form.host }}...</div>
          <div class="text-sm text-color-secondary">
            Mengambil daftar file periode {{ formattedPeriode }} melalui {{ form.method }} dan membandingkan dengan server.
          </div>
        </div>
      </div>

      <section v-else-if="previewResult" class="mc-results">
        <div class="mc-results__header">
          <div>
            <h4 class="mc-results__title">Hasil Audit Fisik vs Server</h4>
            <p class="mc-results__sub">
              <Badge :value="sourceModeLabel(previewResult.sourceMode)" severity="secondary" class="mr-2" />
              Periode <span class="font-mono font-semibold">{{ previewResult.periode }}</span> •
              Path <span class="font-mono">{{ previewResult.path }}</span>
            </p>
          </div>
          <div class="flex align-items-center gap-2">
            <Button
              :label="`Lihat File (${(previewResult.diffItems || []).length})`"
              icon="pi pi-list"
              class="p-button-outlined p-button-sm"
              @click="openFileModal(null)"
            />
            <Badge
              :value="previewResult.summary.missingFromPhysicalCount === 0 ? 'Siap Disimpan' : 'Perlu Perhatian'"
              :severity="previewResult.summary.missingFromPhysicalCount === 0 ? 'success' : 'warning'"
            />
          </div>
        </div>

        <!-- Scorecards (seragam dengan audit-scorecards di DetailDialog) -->
        <div class="mc-scorecards">
          <div class="mc-card mc-card--primary">
            <div class="mc-card__icon"><i class="pi pi-file"></i></div>
            <div class="mc-card__body">
              <span class="mc-card__label">File Fisik</span>
              <span class="mc-card__val">{{ formatNumber(previewResult.summary.physicalTotal) }}</span>
            </div>
          </div>
          <div class="mc-card">
            <div class="mc-card__icon"><i class="pi pi-database"></i></div>
            <div class="mc-card__body">
              <span class="mc-card__label">Server (Existing)</span>
              <span class="mc-card__val">{{ formatNumber(previewResult.summary.serverTotal) }}</span>
            </div>
          </div>
          <div class="mc-card mc-card--success">
            <div class="mc-card__icon"><i class="pi pi-plus-circle"></i></div>
            <div class="mc-card__body">
              <span class="mc-card__label">Data Baru (+)</span>
              <span class="mc-card__val">{{ formatNumber(previewResult.summary.newCount) }}</span>
            </div>
          </div>
          <div class="mc-card mc-card--warning">
            <div class="mc-card__icon"><i class="pi pi-exclamation-triangle"></i></div>
            <div class="mc-card__body">
              <span class="mc-card__label">Kurang di Fisik (-)</span>
              <span class="mc-card__val">{{ formatNumber(previewResult.summary.missingFromPhysicalCount) }}</span>
            </div>
          </div>
        </div>

        <!-- Tabel Perbandingan Harian -->
        <div class="mc-table-wrap">
          <DataTable
            v-if="previewResult.type === 'harian'"
            :value="previewResult.dailyComparison"
            size="small"
            stripedRows
            scrollable
            scrollHeight="250px"
            class="mc-table"
          >
            <Column field="day" header="Tgl" style="width: 64px">
              <template #body="{ data: row }">
                <span class="font-mono font-semibold">{{ String(row.day).padStart(2, '0') }}</span>
              </template>
            </Column>
            <Column field="tanggal" header="Tanggal" style="width: 130px">
              <template #body="{ data: row }">
                <span class="font-mono">{{ row.tanggal }}</span>
              </template>
            </Column>
            <Column field="physicalCount" header="File Fisik" style="width: 120px">
              <template #body="{ data: row }">
                <Button
                  v-if="row.physicalCount > 0 || row.serverCount > 0"
                  :label="formatNumber(row.physicalCount)"
                  icon="pi pi-eye"
                  iconPos="right"
                  class="p-button-text p-button-sm font-mono font-semibold p-0"
                  v-tooltip.top="'Lihat detail bertambah / berkurang'"
                  @click="openFileModal(row.tanggal)"
                />
                <span v-else class="font-mono text-color-secondary">0</span>
              </template>
            </Column>
            <Column field="serverCount" header="Server (Existing)" style="width: 140px">
              <template #body="{ data: row }">
                <span class="font-mono">{{ formatNumber(row.serverCount) }}</span>
              </template>
            </Column>
            <Column header="Status / Selisih">
              <template #body="{ data: row }">
                <Badge
                  :value="row.diff === 0 ? 'Sesuai' : (row.diff > 0 ? `+${row.diff} Baru` : `${row.diff} Kurang`)"
                  :severity="row.diff === 0 ? 'success' : (row.diff > 0 ? 'info' : 'danger')"
                />
              </template>
            </Column>
          </DataTable>

          <!-- Breakdown Bulanan -->
          <DataTable
            v-else
            :value="previewResult.jenisBreakdown"
            size="small"
            stripedRows
            emptyMessage="Tidak ada file bulanan ditemukan pada periode ini."
            class="mc-table"
          >
            <Column field="jenis_file" header="Jenis File" />
            <Column field="count" header="Jumlah File Fisik">
              <template #body="{ data: row }">
                <span class="font-mono font-semibold">{{ formatNumber(row.count) }}</span>
              </template>
            </Column>
          </DataTable>
        </div>
      </section>

      <div v-else class="mc-empty-hint">
        <i class="pi pi-sliders-h"></i>
        <span>Atur metode koneksi dan path folder backup, lalu klik <strong>Proses / Cek Data</strong> untuk melihat perbandingan fisik vs server.</span>
      </div>
    </div>

    <!-- Modal Detail File Terdeteksi (Bertambah / Berkurang / Sesuai) -->
    <Dialog
      v-model:visible="fileModalVisible"
      modal
      :style="{ width: '92vw', maxWidth: '900px' }"
      class="manual-check-dialog"
    >
      <template #header>
        <div class="mc-header">
          <div class="mc-header__left">
            <div class="mc-icon-wrap">
              <i class="pi pi-list text-xl"></i>
            </div>
            <div>
              <div class="mc-title">{{ fileModalTitle }}</div>
              <div class="mc-subtitle">
                <strong>{{ cabangName }}</strong>
                <span class="font-mono"> — {{ cabang }}</span>
              </div>
            </div>
          </div>
          <span class="text-xs text-color-secondary font-mono">
            {{ filteredDiffItems.length }} item ditampilkan
          </span>
        </div>
      </template>

      <div class="mc-modal-body">
        <div class="mc-modal-toolbar">
          <div class="mc-filter-pills" role="group" aria-label="Filter Status">
            <button
              v-for="tab in diffStatusTabs"
              :key="tab.value"
              type="button"
              class="mc-pill"
              :class="{ 'is-active': fileStatusFilter === tab.value }"
              @click="fileStatusFilter = tab.value"
            >
              <span>{{ tab.label }}</span>
              <span class="mc-pill__count font-mono">{{ tab.count }}</span>
            </button>
          </div>

          <div class="mc-search-box">
            <i class="pi pi-search mc-search-box__icon"></i>
            <InputText
              v-model="fileSearch"
              placeholder="Cari kode toko / nama file..."
              class="mc-input mc-search-box__input"
            />
          </div>
        </div>

        <div class="mc-table-wrap">
          <DataTable
            :value="filteredDiffItems"
            size="small"
            stripedRows
            paginator
            :rows="15"
            :rowsPerPageOptions="[15, 30, 50, 100]"
            emptyMessage="Tidak ada item yang cocok dengan filter."
          >
            <Column field="kdtk" header="Kode Toko" sortable style="width: 110px">
              <template #body="{ data: row }">
                <span class="font-mono font-semibold">{{ row.kdtk }}</span>
              </template>
            </Column>
            <Column v-if="previewResult?.type === 'harian'" field="tanggal" header="Tanggal" sortable style="width: 120px">
              <template #body="{ data: row }">
                <span class="font-mono">{{ row.tanggal }}</span>
              </template>
            </Column>
            <Column v-else field="jenis_file" header="Jenis" sortable style="width: 90px" />
            <Column field="name" header="Nama File" sortable>
              <template #body="{ data: row }">
                <span
                  class="font-mono text-sm"
                  :class="{ 'text-color-secondary': row.diffStatus === 'KURANG' }"
                >{{ row.name }}</span>
              </template>
            </Column>
            <Column field="size" header="Ukuran" sortable style="width: 105px">
              <template #body="{ data: row }">
                <span class="font-mono text-sm">{{ row.diffStatus === 'KURANG' ? '—' : formatBytes(row.size) }}</span>
              </template>
            </Column>
            <Column field="diffStatus" header="Status" sortable style="width: 130px">
              <template #body="{ data: row }">
                <Badge
                  :value="row.diffStatus === 'BARU' ? '+ Bertambah' : (row.diffStatus === 'KURANG' ? '- Berkurang' : 'Sesuai')"
                  :severity="row.diffStatus === 'BARU' ? 'info' : (row.diffStatus === 'KURANG' ? 'danger' : 'success')"
                />
              </template>
            </Column>
          </DataTable>
        </div>
      </div>

      <template #footer>
        <div class="mc-footer">
          <Button
            label="Tutup"
            icon="pi pi-times"
            class="p-button-text p-button-secondary"
            @click="fileModalVisible = false"
          />
        </div>
      </template>
    </Dialog>

    <template #footer>
      <div class="mc-footer">
        <Button
          label="Tutup"
          icon="pi pi-times"
          class="p-button-text p-button-secondary"
          :disabled="checking || saving"
          @click="$emit('update:visible', false)"
        />
        <Button
          label="Simpan & Perbarui Server"
          icon="pi pi-save"
          class="p-button-success mc-action-btn"
          :loading="saving"
          :disabled="!previewResult || checking"
          @click="commitSave"
        />
      </div>
    </template>
  </Dialog>
</template>

<script setup>
import { ref, reactive, computed } from 'vue';
import DatePicker from 'primevue/datepicker';
import { useToast } from 'primevue/usetoast';
import { useCabangStore } from '@/stores';
import { rekapBackupService } from '@/services';

const props = defineProps({
  visible: { type: Boolean, default: false },
  cabang:  { type: String,  default: '' },
});

const emit = defineEmits(['update:visible', 'saved']);
const toast = useToast();
const cabangStore = useCabangStore();

const cabangName = computed(() => cabangStore.getCabangName(props.cabang) || props.cabang);

const typeOptions = [
  { label: 'Harian', value: 'harian', icon: 'pi pi-calendar' },
  { label: 'Bulanan', value: 'bulanan', icon: 'pi pi-briefcase' },
];
const methodOptions = [
  { label: 'FTP', value: 'FTP', icon: 'pi pi-cloud-download' },
  { label: 'SSH', value: 'SSH', icon: 'pi pi-desktop' },
];
const osOptions = ['LINUX', 'WINDOWS'];

const loadingConfig = ref(false);
const checking = ref(false);
const saving = ref(false);
const showPassword = ref(false);
const hasSavedPassword = ref(false);
const hasSavedSmbPassword = ref(false);
const lastSuccessAt = ref(null);
const savedPathHarian = ref('');
const savedPathBulanan = ref('');
const previewResult = ref(null);
const fileModalVisible = ref(false);
const fileModalDateFilter = ref(null);
const fileStatusFilter = ref('ALL');
const fileSearch = ref('');

const fileModalTitle = computed(() =>
  fileModalDateFilter.value
    ? `Detail Audit File (${fileModalDateFilter.value})`
    : `Detail Audit File (${previewResult.value?.periode || ''})`
);

const scopedDiffItems = computed(() => {
  const list = previewResult.value?.diffItems || [];
  if (!fileModalDateFilter.value) return list;
  return list.filter(item => item.tanggal === fileModalDateFilter.value);
});

const diffStatusTabs = computed(() => {
  const list = scopedDiffItems.value;
  return [
    { value: 'ALL', label: 'Semua', count: list.length },
    { value: 'BARU', label: 'Bertambah (+)', count: list.filter(i => i.diffStatus === 'BARU').length },
    { value: 'KURANG', label: 'Berkurang (-)', count: list.filter(i => i.diffStatus === 'KURANG').length },
    { value: 'SESUAI', label: 'Sesuai', count: list.filter(i => i.diffStatus === 'SESUAI').length },
  ];
});

const filteredDiffItems = computed(() => {
  const q = fileSearch.value.trim().toLowerCase();
  return scopedDiffItems.value.filter(item => {
    if (fileStatusFilter.value !== 'ALL' && item.diffStatus !== fileStatusFilter.value) return false;
    if (!q) return true;
    return (
      String(item.kdtk || '').toLowerCase().includes(q) ||
      String(item.name || '').toLowerCase().includes(q)
    );
  });
});

const openFileModal = (tanggal = null) => {
  fileModalDateFilter.value = tanggal;
  fileStatusFilter.value = 'ALL';
  fileSearch.value = '';
  fileModalVisible.value = true;
};

const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
};

const now = new Date();
const maxMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 0);
const periodeDate = ref(new Date(now.getFullYear(), now.getMonth(), 1));

const formattedPeriode = computed(() => {
  const d = periodeDate.value instanceof Date ? periodeDate.value : now;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
});

const form = reactive({
  type: 'harian',
  method: 'FTP',
  os: 'LINUX',
  host: '',
  port: 21,
  username: '',
  password: '',
  path: '',
  useSmb: false,
  smbPath: '',
  smbUsername: '',
  smbPassword: '',
});

const sourceModeLabel = (mode) => {
  if (mode === 'SSH_SMB') return 'SSH + SMB Mount';
  if (mode === 'SSH_LOCAL') return 'SSH Lokal';
  return 'FTP';
};

const pathPlaceholder = computed(() => {
  if (form.method === 'FTP') return '/backup/harian/202609';
  return form.os === 'WINDOWS' ? 'J:\\2026\\9' : '/home/backup/202609';
});

const formatNumber = (n) => new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(Number(n) || 0);

const handleOpen = async () => {
  previewResult.value = null;
  showPassword.value = false;
  form.password = '';
  form.smbPassword = '';
  if (!props.cabang) return;

  loadingConfig.value = true;
  try {
    const res = await rekapBackupService.getManualCheckConfig(props.cabang);
    const cfg = res?.data;
    if (cfg) {
      form.method = cfg.method || 'FTP';
      form.os = cfg.os || 'LINUX';
      form.host = cfg.host || '';
      form.port = cfg.port || (form.method === 'SSH' ? 22 : 21);
      form.username = cfg.username || '';
      savedPathHarian.value = cfg.pathHarian || '';
      savedPathBulanan.value = cfg.pathBulanan || '';
      form.path = form.type === 'harian' ? savedPathHarian.value : savedPathBulanan.value;
      form.useSmb = Boolean(cfg.useSmb);
      form.smbPath = cfg.smbPath || '';
      form.smbUsername = cfg.smbUsername || '';
      hasSavedPassword.value = Boolean(cfg.hasSavedPassword);
      hasSavedSmbPassword.value = Boolean(cfg.hasSavedSmbPassword);
      lastSuccessAt.value = cfg.lastSuccessAt || null;
    }
  } catch (err) {
    toast.add({ severity: 'warn', summary: 'Info', detail: err.message || 'Gagal memuat konfigurasi cabang', life: 3000 });
  } finally {
    loadingConfig.value = false;
  }
};

const selectType = (val) => {
  if (form.type === val) return;
  form.type = val;
  previewResult.value = null;
  form.path = val === 'harian' ? savedPathHarian.value : savedPathBulanan.value;
};

const selectMethod = (val) => {
  if (form.method === val) return;
  form.method = val;
  previewResult.value = null;
  if (val === 'FTP' && form.port === 22) form.port = 21;
  if (val === 'SSH' && form.port === 21) form.port = 22;
};

const runPreview = async () => {
  const isSmbMode = form.method === 'SSH' && form.os === 'WINDOWS' && form.useSmb;

  if (!String(form.host || '').trim() || !String(form.username || '').trim()) {
    toast.add({ severity: 'warn', summary: 'Validasi', detail: 'Host / IP dan Username wajib diisi.', life: 3500 });
    return;
  }
  if (!form.password && !hasSavedPassword.value) {
    toast.add({ severity: 'warn', summary: 'Validasi', detail: 'Password wajib diisi.', life: 3500 });
    return;
  }
  if (isSmbMode && !String(form.smbPath || '').trim()) {
    toast.add({ severity: 'warn', summary: 'Validasi', detail: 'SMB / UNC Path wajib diisi saat mode Mounting External (SMB) aktif.', life: 3500 });
    return;
  }
  if (!isSmbMode && !String(form.path || '').trim()) {
    toast.add({ severity: 'warn', summary: 'Validasi', detail: 'Path Folder Backup wajib diisi.', life: 3500 });
    return;
  }

  checking.value = true;
  previewResult.value = null;
  try {
    const res = await rekapBackupService.previewManualCheck({
      cabang: props.cabang,
      type: form.type,
      periode: formattedPeriode.value,
      method: form.method,
      connection: {
        host: form.host,
        port: form.port,
        username: form.username,
        password: form.password,
        os: form.os,
        path: isSmbMode ? '' : form.path,
        useSmb: isSmbMode,
        smbPath: isSmbMode ? form.smbPath : '',
        smbUsername: isSmbMode ? form.smbUsername : '',
        smbPassword: isSmbMode ? form.smbPassword : '',
      },
    });
    previewResult.value = res.data;
    hasSavedPassword.value = true;
    if (!isSmbMode) {
      if (form.type === 'harian') savedPathHarian.value = form.path;
      else savedPathBulanan.value = form.path;
    }

    toast.add({
      severity: 'info',
      summary: 'Pengecekan Berhasil',
      detail: 'Konfigurasi koneksi tersimpan. Periksa hasil sebelum klik Simpan.',
      life: 4000,
    });
  } catch (err) {
    const msg = err.response?.data?.message || err.message || 'Gagal mengecek data fisik';
    toast.add({ severity: 'error', summary: 'Gagal Cek Data', detail: msg, life: 5000 });
  } finally {
    checking.value = false;
  }
};

const commitSave = async () => {
  if (!previewResult.value) return;
  saving.value = true;
  try {
    await rekapBackupService.commitManualCheck({
      cabang: props.cabang,
      type: previewResult.value.type,
      periode: previewResult.value.periode,
    });
    toast.add({
      severity: 'success',
      summary: 'Tersimpan',
      detail: `Data ${previewResult.value.type} periode ${previewResult.value.periode} berhasil diperbarui.`,
      life: 3500,
    });
    emit('saved');
    emit('update:visible', false);
  } catch (err) {
    const msg = err.response?.data?.message || err.message || 'Gagal menyimpan data ke server';
    toast.add({ severity: 'error', summary: 'Gagal Simpan', detail: msg, life: 5000 });
  } finally {
    saving.value = false;
  }
};
</script>

<style scoped>
:deep(.manual-check-dialog .p-dialog-header) {
  padding: 1.15rem 1.5rem;
  border-bottom: 1px solid var(--surface-border);
}

:deep(.manual-check-dialog .p-dialog-content) {
  padding: 1.25rem 1.5rem;
}

:deep(.manual-check-dialog .p-dialog-footer) {
  padding: 0.875rem 1.5rem;
  border-top: 1px solid var(--surface-border);
}

.mc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  width: 100%;
  flex-wrap: wrap;
}

.mc-header__left {
  display: flex;
  align-items: center;
  gap: 0.875rem;
}

.mc-icon-wrap {
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: var(--primary-color, #6366f1);
  color: var(--primary-contrast-color, #ffffff);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.mc-title {
  font-size: 1.05rem;
  font-weight: 700;
  color: var(--text-color);
  line-height: 1.25;
}

.mc-subtitle {
  font-size: 0.825rem;
  color: var(--text-color-secondary);
}

.mc-subtitle strong {
  color: var(--text-color);
}

.mc-last-sync {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--green-700, #15803d);
  background: rgba(34, 197, 94, 0.12);
  border: 1px solid rgba(34, 197, 94, 0.25);
  padding: 0.3rem 0.65rem;
  border-radius: 999px;
}

.mc-body {
  display: flex;
  flex-direction: column;
  gap: 1.125rem;
}

.mc-panel {
  background: var(--surface-ground);
  border: 1px solid var(--surface-border);
  border-radius: 12px;
  padding: 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.mc-top-bar {
  display: flex;
  align-items: flex-end;
  gap: 0.875rem;
  flex-wrap: wrap;
  padding-bottom: 0.875rem;
  border-bottom: 1px solid var(--surface-border);
}

.mc-segmented {
  display: inline-flex;
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  border-radius: 8px;
  padding: 3px;
  gap: 2px;
  height: 38px;
}

.mc-segmented__btn {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0 0.85rem;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-color-secondary);
  font-size: 0.825rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}

.mc-segmented__btn:hover {
  color: var(--text-color);
}

.mc-segmented__btn.is-active {
  background: var(--primary-color, #6366f1);
  color: var(--primary-contrast-color, #ffffff);
}

.mc-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  gap: 0.875rem;
}

.mc-col-2 { grid-column: span 2; }
.mc-col-3 { grid-column: span 3; }
.mc-col-4 { grid-column: span 4; }
.mc-col-6 { grid-column: span 6; }
.mc-col-12 { grid-column: span 12; }

.mc-field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}

.mc-field--periode { width: 155px; }
.mc-field--os { width: 140px; }

.mc-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.775rem;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.mc-saved-tag {
  font-size: 0.68rem;
  font-weight: 600;
  color: var(--green-700, #15803d);
  background: rgba(34, 197, 94, 0.12);
  padding: 0.1rem 0.4rem;
  border-radius: 4px;
}

.mc-input,
:deep(.mc-dropdown.p-dropdown),
:deep(.mc-datepicker .p-inputtext) {
  height: 38px;
  border-radius: 8px;
  font-size: 0.875rem;
  width: 100%;
}

.mc-password-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.mc-input--with-icon {
  padding-right: 2.25rem;
}

.mc-eye-btn {
  position: absolute;
  right: 0.5rem;
  background: transparent;
  border: none;
  color: var(--text-color-secondary);
  cursor: pointer;
  padding: 0.25rem;
  display: flex;
  align-items: center;
}

.mc-eye-btn:hover {
  color: var(--text-color);
}

.mc-smb-box {
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  border-radius: 10px;
  overflow: hidden;
}

.mc-smb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.65rem 0.875rem;
  color: var(--text-color);
  font-size: 0.8rem;
  font-weight: 600;
}

.mc-smb-toggle__left {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.mc-smb-fields {
  padding: 0 0.875rem 0.875rem;
  border-top: 1px solid var(--surface-border);
  padding-top: 0.75rem;
}

.mc-panel__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}

.mc-hint {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.775rem;
  color: var(--text-color-secondary);
}

.mc-action-btn {
  height: 38px;
  border-radius: 8px;
  font-weight: 600;
}

.mc-state-box,
.mc-empty-hint {
  display: flex;
  align-items: center;
  gap: 0.875rem;
  padding: 1rem 1.25rem;
  border-radius: 10px;
  border: 1px dashed var(--surface-border);
  background: var(--surface-card);
  color: var(--text-color-secondary);
  font-size: 0.85rem;
}

.mc-results {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.mc-results__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
}

.mc-results__title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 700;
  color: var(--text-color);
}

.mc-results__sub {
  margin: 0.15rem 0 0;
  font-size: 0.78rem;
  color: var(--text-color-secondary);
}

.mc-scorecards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.75rem;
}

.mc-card {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem 0.875rem;
  background: var(--surface-card);
  border: 1px solid var(--surface-border);
  border-radius: 10px;
}

.mc-card__icon {
  width: 36px;
  height: 36px;
  border-radius: 8px;
  background: var(--surface-ground);
  color: var(--text-color-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.mc-card--primary .mc-card__icon {
  background: rgba(99, 102, 241, 0.12);
  color: var(--primary-color, #6366f1);
}

.mc-card--success .mc-card__icon {
  background: rgba(34, 197, 94, 0.12);
  color: var(--green-600, #16a34a);
}

.mc-card--warning .mc-card__icon {
  background: rgba(245, 158, 11, 0.12);
  color: var(--orange-600, #d97706);
}

.mc-card__body {
  display: flex;
  flex-direction: column;
}

.mc-card__label {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-color-secondary);
}

.mc-card__val {
  font-size: 1.15rem;
  font-weight: 700;
  color: var(--text-color);
  font-variant-numeric: tabular-nums;
}

.mc-table-wrap {
  border: 1px solid var(--surface-border);
  border-radius: 10px;
  overflow: hidden;
}

.mc-modal-body {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.mc-modal-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
}

.mc-filter-pills {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  flex-wrap: wrap;
}

.mc-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.4rem 0.75rem;
  border-radius: 999px;
  border: 1px solid var(--surface-border);
  background: var(--surface-ground);
  color: var(--text-color-secondary);
  font-size: 0.8rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.mc-pill:hover {
  color: var(--text-color);
  border-color: var(--primary-color, #6366f1);
}

.mc-pill.is-active {
  background: var(--primary-color, #6366f1);
  border-color: var(--primary-color, #6366f1);
  color: var(--primary-contrast-color, #ffffff);
}

.mc-pill__count {
  font-size: 0.72rem;
  padding: 0.05rem 0.4rem;
  border-radius: 999px;
  background: rgba(128, 128, 128, 0.15);
}

.mc-pill.is-active .mc-pill__count {
  background: rgba(255, 255, 255, 0.22);
}

.mc-search-box {
  position: relative;
  width: 260px;
}

.mc-search-box__icon {
  position: absolute;
  left: 0.75rem;
  top: 50%;
  transform: translateY(-50%);
  color: var(--text-color-secondary);
  font-size: 0.825rem;
  pointer-events: none;
}

.mc-search-box__input {
  padding-left: 2.2rem !important;
}

.mc-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  width: 100%;
}

@media (max-width: 768px) {
  .mc-col-2,
  .mc-col-3,
  .mc-col-4,
  .mc-col-6 {
    grid-column: span 12;
  }

  .mc-scorecards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
