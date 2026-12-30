const state = {
  imageBase64: null,
  selectedClasses: [],
  groupType: "Dataset",
  roadAllowed: false,
  heuristic: null,
  gps: { lat: null, lon: null, acc: null, source: "none" },
  captures: [],
  filter: "Semua",
  hasTrainedModel: false,
};

const $ = (id) => document.getElementById(id);

// ===== TAB NAVIGATION =====
document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${tab}`).classList.add("active");
    if (tab === "daftar" || tab === "ekspor") loadCaptures();
  });
});

// ===== CHECK MODEL STATUS =====
async function checkModelStatus() {
  try {
    const res = await fetch("/api/model-status");
    const data = await res.json();
    state.hasTrainedModel = Boolean(data.has_trained_model);
    if (state.hasTrainedModel) {
      $("modelModeBadge").textContent = "Model YOLOv5s Aktif";
      $("modelModeBadge").style.background = "#dcfce7";
      $("modelModeBadge").style.color = "#166534";
      $("modelHonestNote").textContent = `Model terlatih ditemukan (${data.models.join(", ")}).`;
    }
  } catch (_) {}
}

// ===== EXIF GPS PARSER (PURE JS FOR JPEG) =====
function parseExifGps(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xFFD8) return null;
  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xFFE1) {
      if (view.getUint32(offset + 2, false) !== 0x45786966) return null;
      const tiffStart = offset + 8;
      const little = view.getUint16(tiffStart, false) === 0x4949;
      const firstIfd = view.getUint32(tiffStart + 4, little);
      const ifd0 = tiffStart + firstIfd;
      const entries = view.getUint16(ifd0, little);
      let gpsIfdOffset = null;
      for (let i = 0; i < entries; i++) {
        const ent = ifd0 + 2 + i * 12;
        if (view.getUint16(ent, little) === 0x8825) {
          gpsIfdOffset = tiffStart + view.getUint32(ent + 8, little);
          break;
        }
      }
      if (!gpsIfdOffset) return null;
      const gpsEntries = view.getUint16(gpsIfdOffset, little);
      let latRef = "N", lonRef = "E", latArr = null, lonArr = null;
      const readRationals = (off) => {
        const base = tiffStart + off;
        return [0, 1, 2].map((k) => {
          const num = view.getUint32(base + k * 8, little);
          const den = view.getUint32(base + k * 8 + 4, little);
          return den ? num / den : 0;
        });
      };
      for (let i = 0; i < gpsEntries; i++) {
        const ent = gpsIfdOffset + 2 + i * 12;
        const tag = view.getUint16(ent, little);
        if (tag === 1) latRef = String.fromCharCode(view.getUint8(ent + 8));
        if (tag === 2) latArr = readRationals(view.getUint32(ent + 8, little));
        if (tag === 3) lonRef = String.fromCharCode(view.getUint8(ent + 8));
        if (tag === 4) lonArr = readRationals(view.getUint32(ent + 8, little));
      }
      if (latArr && lonArr) {
        let lat = latArr[0] + latArr[1] / 60 + latArr[2] / 3600;
        let lon = lonArr[0] + lonArr[1] / 60 + lonArr[2] / 3600;
        if (latRef === "S") lat = -lat;
        if (lonRef === "W") lon = -lon;
        if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
          return { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) };
        }
      }
      return null;
    } else if ((marker & 0xFF00) !== 0xFF00) {
      break;
    } else {
      offset += view.getUint16(offset, false);
    }
  }
  return null;
}

// ===== GPS DISPLAY & GEOLOCATION =====
function updateGpsUi() {
  const { lat, lon, acc, source } = state.gps;
  if (lat !== null && lon !== null) {
    $("gpsStatusBox").textContent = "Koordinat GPS tersedia.";
    $("gpsDetails").classList.remove("hidden");
    $("valLat").textContent = lat;
    $("valLon").textContent = lon;
    $("valAcc").textContent = acc !== null ? `${Math.round(acc)} m` : "Tidak tercatat";
    $("valGpsSrc").textContent =
      source === "device" ? "GPS Perangkat" : source === "exif" ? "EXIF Foto" : "Input Manual";
    $("gpsMapsLink").href = `https://maps.google.com/?q=${lat},${lon}`;
    $("gpsActionRow").classList.remove("hidden");
    $("manualGpsBox").classList.add("hidden");
  } else {
    $("gpsStatusBox").textContent = "GPS tidak tersedia dari perangkat maupun EXIF foto.";
    $("gpsDetails").classList.add("hidden");
    $("gpsActionRow").classList.add("hidden");
    $("manualGpsBox").classList.remove("hidden");
  }
}

function requestDeviceGps() {
  if (!navigator.geolocation) {
    state.gps = { lat: null, lon: null, acc: null, source: "none" };
    updateGpsUi();
    return;
  }
  $("gpsStatusBox").textContent = "Mengambil lokasi GPS perangkat...";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.gps = {
        lat: Number(pos.coords.latitude.toFixed(6)),
        lon: Number(pos.coords.longitude.toFixed(6)),
        acc: pos.coords.accuracy,
        source: "device",
      };
      updateGpsUi();
    },
    () => {
      if (state.gps.source !== "exif") {
        state.gps = { lat: null, lon: null, acc: null, source: "none" };
      }
      updateGpsUi();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
}

$("btnRefreshGps").addEventListener("click", requestDeviceGps);

$("btnClearGps").addEventListener("click", () => {
  state.gps = { lat: null, lon: null, acc: null, source: "none" };
  updateGpsUi();
});

$("btnApplyManualGps").addEventListener("click", () => {
  const lat = parseFloat($("manualLat").value);
  const lon = parseFloat($("manualLon").value);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    alert("Masukkan Latitude (-90..90) dan Longitude (-180..180) yang valid.");
    return;
  }
  state.gps = { lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)), acc: null, source: "manual" };
  updateGpsUi();
});

// ===== GERBANG JALAN & HEURISTIK ANALISIS CITRA =====
function analyzeImageHeuristic(imgEl) {
  const w = 160, h = 160;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(imgEl, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  let grayCount = 0, bottomGrayCount = 0, brightCount = 0, warmIndoor = 0, coloredBottom = 0, skinTone = 0, darkPothole = 0;
  const gray = new Float32Array(w * h);
  const halfY = Math.floor(h * 0.45);
  const bottomTotal = (h - halfY) * w;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = lum;

      const isAsphaltGray = sat < 0.20 && lum >= 32 && lum <= 195;
      if (isAsphaltGray) grayCount++;
      if (y >= halfY && isAsphaltGray) bottomGrayCount++;
      if (y >= halfY && sat > 0.23) coloredBottom++;
      if (lum > 210 && sat < 0.25) brightCount++;
      if (r > g + 14 && g > b + 8 && lum > 95) warmIndoor++;
      if (r > 95 && g > 40 && b > 20 && r > g && r > b && Math.abs(r - g) > 15 && lum > 110) skinTone++;
      if (lum < 58 && sat < 0.22) darkPothole++;
    }
  }

  let gxSum = 0, gySum = 0, strongEdges = 0, gridLines = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
      const gy = Math.abs(gray[idx + w] - gray[idx - w]);
      gxSum += gx;
      gySum += gy;
      if (gx + gy > 45) strongEdges++;
      if ((gx > 42 && gy < 7) || (gy > 42 && gx < 7)) gridLines++;
    }
  }

  const total = w * h;
  const asphaltRatio = grayCount / total;
  const bottomAsphaltRatio = bottomGrayCount / bottomTotal;
  const bottomColoredRatio = coloredBottom / bottomTotal;
  const brightRatio = brightCount / total;
  const warmRatio = warmIndoor / total;
  const skinRatio = skinTone / total;
  const darkRatio = darkPothole / total;
  const edgeDensity = strongEdges / total;
  const gridRatio = gridLines / total;

  // Gerbang Jalan ketat: tolak foto ruangan, meja/kursi kayu, lantai keramik, pakaian, indoor
  let isRoad = true;
  let gateReason = "Citra memenuhi karakteristik tekstur permukaan jalan.";
  if (warmRatio > 0.14 || bottomColoredRatio > 0.22 || skinRatio > 0.18) {
    isRoad = false;
    gateReason = "Ditolak Gerbang Jalan: Foto terdeteksi bukan jalan raya (terdapat dominasi warna hangat/furnitur/pakaian/objek non-jalan).";
  } else if (bottomAsphaltRatio < 0.42 || asphaltRatio < 0.30) {
    isRoad = false;
    gateReason = "Ditolak Gerbang Jalan: Bagian bawah citra tidak didominasi permukaan aspal/perkerasan jalan.";
  } else if (gridRatio > 0.045 && bottomAsphaltRatio < 0.65) {
    isRoad = false;
    gateReason = "Ditolak Gerbang Jalan: Pola garis lurus beraturan terindikasi sebagai lantai keramik/dinding/ruangan indoor.";
  } else if (brightRatio > 0.22 && bottomAsphaltRatio < 0.55) {
    isRoad = false;
    gateReason = "Ditolak Gerbang Jalan: Pencahayaan terang terindikasi sebagai ruangan indoor atau objek non-jalan.";
  }

  // Evaluasi independen tiap kelas (multi-kelas: bisa mendeteksi >1 kelas sekaligus)
  let bottomPuddle = 0;
  for (let y = halfY; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // Genangan air di lubang jalan: cerah/reflektif dengan saturasi rendah
      if (sat < 0.24 && lum > 175) bottomPuddle++;
    }
  }
  const puddleRatio = bottomPuddle / bottomTotal;

  const detections = [];
  if (isRoad) {
    // 1. D40 (Lubang / Genangan Lubang)
    const potholeScore = darkRatio * 1.1 + puddleRatio * 0.9;
    if ((darkRatio > 0.10 || puddleRatio > 0.08) && edgeDensity > 0.06) {
      const conf = Math.min(84, Math.round(54 + potholeScore * 110));
      detections.push({
        cls: "D40",
        conf,
        reason: puddleRatio > 0.08
          ? "Terdapat cekungan/genangan reflektif dengan tepi aspal kontras (indikasi lubang tergenang)."
          : "Terdapat area gelap terkonsentrasi dengan tepi kontras (indikasi lubang).",
      });
    }

    // 2. D20 (Retak Kulit Buaya)
    if (edgeDensity > 0.13) {
      const balance = 1 - Math.abs(gxSum - gySum) / (gxSum + gySum + 1);
      if (balance > 0.72) {
        const conf = Math.min(80, Math.round(50 + edgeDensity * 105));
        detections.push({
          cls: "D20",
          conf,
          reason: "Kepadatan tepi tinggi di berbagai arah (indikasi jaringan retak kulit buaya).",
        });
      }
    }

    // 3. D00 (Retak Memanjang)
    if (gxSum > gySum * 1.22 && edgeDensity > 0.055) {
      const conf = Math.min(76, Math.round(52 + ((gxSum - gySum) / (gxSum + gySum + 1)) * 65));
      detections.push({
        cls: "D00",
        conf,
        reason: "Dominasi gradien tepi vertikal/memanjang pada permukaan jalan.",
      });
    }

    // 4. D10 (Retak Melintang)
    if (gySum > gxSum * 1.22 && edgeDensity > 0.055) {
      const conf = Math.min(76, Math.round(52 + ((gySum - gxSum) / (gxSum + gySum + 1)) * 65));
      detections.push({
        cls: "D10",
        conf,
        reason: "Dominasi gradien tepi horizontal/melintang pada permukaan jalan.",
      });
    }

    // 5. Tidak Ada Kerusakan jika permukaan rata dan tidak ada kelas kerusakan terdeteksi
    if (detections.length === 0 && edgeDensity < 0.05) {
      detections.push({
        cls: "Tidak Ada Kerusakan",
        conf: 62,
        reason: "Tekstur permukaan jalan cenderung rata dengan sedikit tepi retakan.",
      });
    }
  }

  detections.sort((a, b) => b.conf - a.conf);
  const top = detections[0] || {
    cls: "Tidak Ada Kerusakan",
    conf: 45,
    reason: "Permukaan tampak seragam atau ambigu; saran lemah sehingga tidak dipilih otomatis.",
  };

  return { isRoad, gateReason, detections, sugClass: top.cls, conf: top.conf, reason: top.reason };
}

function handleSelectedFile(file, fromCamera) {
  if (!file) return;
  state.selectedClasses = [];
  document.querySelectorAll(".cls-btn").forEach((b) => b.classList.remove("selected"));

  // Baca EXIF jika dari galeri, atau GPS perangkat jika kamera
  const bufReader = new FileReader();
  bufReader.onload = (ev) => {
    const exifGps = parseExifGps(ev.target.result);
    if (exifGps) {
      state.gps = { lat: exifGps.lat, lon: exifGps.lon, acc: null, source: "exif" };
      updateGpsUi();
    } else if (fromCamera) {
      requestDeviceGps();
    } else {
      state.gps = { lat: null, lon: null, acc: null, source: "none" };
      updateGpsUi();
    }
  };
  bufReader.readAsArrayBuffer(file);

  // Tampilkan pratinjau & analisis heuristik
  const imgReader = new FileReader();
  imgReader.onload = (ev) => {
    state.imageBase64 = ev.target.result;
    $("previewImg").src = state.imageBase64;
    $("previewBox").classList.remove("hidden");

    const imgObj = new Image();
    imgObj.onload = () => {
      const h = analyzeImageHeuristic(imgObj);
      state.heuristic = h;
      state.roadAllowed = h.isRoad;

      const banner = $("roadGateBanner");
      banner.classList.remove("hidden", "alert-danger", "alert-ok");
      banner.classList.add(h.isRoad ? "alert-ok" : "alert-danger");
      banner.textContent = h.gateReason;

      if (h.isRoad) {
        const hBox = $("heuristicBox");
        hBox.classList.remove("hidden");
        const strong = h.detections.filter((d) => d.conf >= 60);
        if (strong.length > 0) {
          const summaryStr = strong.map((d) => `${d.cls} (${d.conf}%)`).join(", ");
          const reasonsStr = strong.map((d) => `${d.cls}: ${d.reason}`).join("<br>");
          hBox.innerHTML =
            `<strong>Saran Heuristik Multi-Kelas (Bukan Model AI Terlatih):</strong> ${summaryStr}<br>` +
            `<span class="note-text">${reasonsStr}</span>`;
          setSelectedClasses(strong.map((d) => d.cls));
        } else {
          hBox.innerHTML =
            `<strong>Saran Heuristik (Bukan Model AI Terlatih):</strong> Keyakinan lemah (${h.conf}%) — pilih kelas manual.<br>` +
            `<span class="note-text">Alasan: ${h.reason}</span>`;
        }
      } else {
        $("heuristicBox").classList.add("hidden");
      }
      refreshSaveButton();
    };
    imgObj.src = state.imageBase64;
  };
  imgReader.readAsDataURL(file);
}

$("inputCamera").addEventListener("change", (e) => handleSelectedFile(e.target.files[0], true));
$("inputGallery").addEventListener("change", (e) => handleSelectedFile(e.target.files[0], false));

function setSelectedClasses(clsList) {
  state.selectedClasses = [...new Set(clsList)];
  const isNormal = state.selectedClasses.length === 1 && state.selectedClasses[0] === "Tidak Ada Kerusakan";
  state.groupType = isNormal ? "Pembanding" : "Dataset";
  document.querySelectorAll(".cls-btn").forEach((b) => {
    b.classList.toggle("selected", state.selectedClasses.includes(b.dataset.cls));
  });
  $("selectedGroupText").textContent = state.groupType;
  refreshSaveButton();
}

function toggleClass(cls) {
  if (cls === "Tidak Ada Kerusakan") {
    if (state.selectedClasses.includes("Tidak Ada Kerusakan")) {
      setSelectedClasses([]);
    } else {
      setSelectedClasses(["Tidak Ada Kerusakan"]);
    }
    return;
  }
  const withoutNormal = state.selectedClasses.filter((c) => c !== "Tidak Ada Kerusakan");
  if (withoutNormal.includes(cls)) {
    setSelectedClasses(withoutNormal.filter((c) => c !== cls));
  } else {
    setSelectedClasses([...withoutNormal, cls]);
  }
}

document.querySelectorAll(".cls-btn").forEach((btn) => {
  btn.addEventListener("click", () => toggleClass(btn.dataset.cls));
});

function refreshSaveButton() {
  $("btnSaveCapture").disabled = !(state.imageBase64 && state.roadAllowed && state.selectedClasses.length > 0);
}

// ===== INDEXEDDB STORAGE (PERSISTEN DI BROWSER HP & DESKTOP, TANPA SERVER) =====
const DB_NAME = "road_damage_db";
const DB_STORE = "captures";
const CLASS_TO_ID = { D00: 0, D10: 1, D20: 2, D40: 3, "Tidak Ada Kerusakan": -1 };

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: "id", autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbAddCapture(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    const store = tx.objectStore(DB_STORE);
    const req = store.add(record);
    req.onsuccess = () => resolve({ ...record, id: req.result });
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAllCaptures() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readonly");
    const req = tx.objectStore(DB_STORE).getAll();
    req.onsuccess = () => resolve((req.result || []).sort((a, b) => b.id - a.id));
    req.onerror = () => reject(req.error);
  });
}

async function dbUpdateGroup(id, groupType) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    const store = tx.objectStore(DB_STORE);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return resolve(null);
      item.group_type = groupType;
      const putReq = store.put(item);
      putReq.onsuccess = () => resolve(item);
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

async function dbDeleteCapture(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    const req = tx.objectStore(DB_STORE).delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

// ===== SAVE CAPTURE =====
$("btnSaveCapture").addEventListener("click", async () => {
  $("saveErrorMsg").classList.add("hidden");
  $("btnSaveCapture").disabled = true;
  $("btnSaveCapture").textContent = "Menyimpan...";
  try {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const ext = state.imageBase64.startsWith("data:image/png") ? ".png" : ".jpg";
    const filename = `road_${stamp}_${now.getMilliseconds()}${ext}`;
    const mapsUrl = state.gps.lat !== null && state.gps.lon !== null ? `https://maps.google.com/?q=${state.gps.lat},${state.gps.lon}` : "";

    const damageClassStr = state.selectedClasses.join(", ");
    const item = await dbAddCapture({
      filename,
      image_base64: state.imageBase64,
      damage_class: damageClassStr,
      damage_classes: [...state.selectedClasses],
      group_type: state.groupType,
      heuristic_class: state.heuristic ? state.heuristic.detections.map((d) => d.cls).join(", ") : null,
      heuristic_conf: state.heuristic ? state.heuristic.conf : null,
      heuristic_reason: state.heuristic ? state.heuristic.reason : null,
      latitude: state.gps.lat,
      longitude: state.gps.lon,
      accuracy: state.gps.acc,
      gps_source: state.gps.source,
      maps_url: mapsUrl,
      captured_at: now.toISOString(),
    });

    $("captureWorkflow").classList.add("hidden");
    $("saveSuccessCard").classList.remove("hidden");
    const coordStr = item.latitude !== null ? `${item.latitude}, ${item.longitude} (${item.gps_source})` : "Tanpa koordinat GPS";
    $("saveSuccessInfo").textContent = `Kelas: ${item.damage_class} | Kelompok: ${item.group_type} | Lokasi: ${coordStr}`;
    if (item.maps_url) {
      $("saveSuccessMaps").href = item.maps_url;
      $("saveSuccessMaps").classList.remove("hidden");
    } else {
      $("saveSuccessMaps").classList.add("hidden");
    }
    loadCaptures();
  } catch (err) {
    $("saveErrorMsg").textContent = err.message || "Gagal menyimpan ke penyimpanan browser.";
    $("saveErrorMsg").classList.remove("hidden");
  } finally {
    $("btnSaveCapture").textContent = "Simpan ke Database";
    refreshSaveButton();
  }
});

$("btnTakeAgain").addEventListener("click", () => {
  state.imageBase64 = null;
  state.selectedClasses = [];
  state.roadAllowed = false;
  state.heuristic = null;
  state.gps = { lat: null, lon: null, acc: null, source: "none" };
  $("inputCamera").value = "";
  $("inputGallery").value = "";
  $("previewBox").classList.add("hidden");
  $("roadGateBanner").classList.add("hidden");
  $("heuristicBox").classList.add("hidden");
  document.querySelectorAll(".cls-btn").forEach((b) => b.classList.remove("selected"));
  updateGpsUi();
  refreshSaveButton();
  $("saveSuccessCard").classList.add("hidden");
  $("captureWorkflow").classList.remove("hidden");
});

// ===== LOAD, LIST, DELETE, MOVE GROUP =====
async function loadCaptures() {
  try {
    state.captures = await dbGetAllCaptures();
    const total = state.captures.length;
    const pct = Math.min(100, Math.round((total / 20) * 100));
    $("topProgressBadge").textContent = `${total} / 20 foto`;
    $("progressFill").style.width = `${pct}%`;
    $("progressLabel").textContent = `${total} dari 20 foto terkumpul (boleh lebih dari 20)`;
    renderList();
    renderExportSummary();
  } catch (_) {}
}

function renderList() {
  const box = $("captureList");
  const filtered = state.captures.filter((it) => state.filter === "Semua" || it.group_type === state.filter);
  if (filtered.length === 0) {
    box.innerHTML = `<div class="card note-text">Belum ada data pada kelompok ini.</div>`;
    return;
  }
  box.innerHTML = filtered
    .map((it) => {
      const coord = it.latitude !== null ? `${it.latitude}, ${it.longitude}` : "GPS tidak tersedia";
      const nextGrp = it.group_type === "Dataset" ? "Pembanding" : "Dataset";
      return `
        <div class="capture-item">
          <img src="${it.image_base64}" class="capture-thumb" alt="${it.damage_class}" />
          <div class="capture-meta">
            <div><strong>${it.damage_class}</strong> &bull; <span class="badge-warn">${it.group_type}</span></div>
            <div>Koordinat: ${coord} (${it.gps_source})</div>
            ${it.maps_url ? `<a href="${it.maps_url}" target="_blank" rel="noopener" class="maps-link">Google Maps</a>` : ""}
            <div class="capture-actions">
              <button type="button" class="btn btn-sm btn-outline" onclick="moveGroup(${it.id}, '${nextGrp}')">Pindah ke ${nextGrp}</button>
              <button type="button" class="btn btn-sm btn-danger" onclick="deleteCapture(${it.id})">Hapus</button>
            </div>
          </div>
        </div>`;
    })
    .join("");
}

window.moveGroup = async (id, nextGroup) => {
  await dbUpdateGroup(id, nextGroup);
  loadCaptures();
};

window.deleteCapture = async (id) => {
  if (!confirm("Hapus foto ini dari database?")) return;
  await dbDeleteCapture(id);
  loadCaptures();
};

document.querySelectorAll(".filter-btn").forEach((b) => {
  b.addEventListener("click", () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll(".filter-btn").forEach((x) => x.classList.remove("active"));
    b.classList.add("active");
    renderList();
  });
});

// ===== PURE-JS ZIP BUILDER (TANPA LIBRARY EKSTERNAL) =====
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tbl[i] = c;
  }
  return tbl;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBlob(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const content = typeof data === "string" ? enc.encode(data) : data;
    const crc = crc32(content);

    const lh = new ArrayBuffer(30);
    const lv = new DataView(lh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, content.length, true);
    lv.setUint32(22, content.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);

    localParts.push(new Uint8Array(lh), nameBytes, content);

    const ch = new ArrayBuffer(46);
    const cv = new DataView(ch);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, content.length, true);
    cv.setUint32(24, content.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);

    centralParts.push(new Uint8Array(ch), nameBytes);
    offset += 30 + nameBytes.length + content.length;
  }

  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], { type: "application/zip" });
}

function dataUrlToUint8(dataUrl) {
  const b64 = dataUrl.split(",")[1];
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

// ===== EXPORT ZIP =====
function getRowClasses(it) {
  if (Array.isArray(it.damage_classes) && it.damage_classes.length) return it.damage_classes;
  return String(it.damage_class || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function renderExportSummary() {
  const counts = { Dataset: 0, Pembanding: 0, D00: 0, D10: 0, D20: 0, D40: 0, "Tidak Ada Kerusakan": 0 };
  state.captures.forEach((it) => {
    counts[it.group_type] = (counts[it.group_type] || 0) + 1;
    getRowClasses(it).forEach((c) => {
      counts[c] = (counts[c] || 0) + 1;
    });
  });
  $("exportSummary").innerHTML = [
    ["Total Foto", state.captures.length],
    ["Dataset / Pembanding", `${counts.Dataset} / ${counts.Pembanding}`],
    ["D00 / D10", `${counts.D00} / ${counts.D10}`],
    ["D20 / D40 / Normal", `${counts.D20} / ${counts.D40} / ${counts["Tidak Ada Kerusakan"]}`],
  ]
    .map(([k, v]) => `<div class="summary-box"><div class="lbl">${k}</div><strong>${v}</strong></div>`)
    .join("");
}

$("btnExportZip").addEventListener("click", async () => {
  const st = $("exportStatusMsg");
  st.classList.add("hidden");
  $("btnExportZip").disabled = true;
  $("btnExportZip").textContent = "Menyiapkan ZIP...";
  try {
    const rows = await dbGetAllCaptures();
    if (!rows.length) throw new Error("Belum ada data foto untuk diekspor. Ambil minimal 1 foto terlebih dahulu.");
    rows.reverse();

    const entries = [];
    const countsCls = { D00: 0, D10: 0, D20: 0, D40: 0, "Tidak Ada Kerusakan": 0 };
    const countsGrp = { Dataset: 0, Pembanding: 0 };
    const csvLines = ["id,nama_file,kelompok,kelas,latitude,longitude,akurasi_meter,sumber_gps,waktu_ambil,tautan_maps"];

    for (const r of rows) {
      entries.push({ name: `images/${r.filename}`, data: dataUrlToUint8(r.image_base64) });
      const stem = r.filename.replace(/\.[^.]+$/, "");
      const rowClasses = getRowClasses(r);
      const lblText = rowClasses
        .map((c) => `${CLASS_TO_ID[c] ?? -1} ${c}`)
        .join("\n") + "\n";
      entries.push({ name: `labels/${stem}.txt`, data: lblText });

      rowClasses.forEach((c) => {
        countsCls[c] = (countsCls[c] || 0) + 1;
      });
      countsGrp[r.group_type] = (countsGrp[r.group_type] || 0) + 1;

      const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      csvLines.push([
        r.id, esc(r.filename), esc(r.group_type), esc(r.damage_class),
        r.latitude ?? "", r.longitude ?? "", r.accuracy ?? "",
        esc(r.gps_source), esc(r.captured_at), esc(r.maps_url || "")
      ].join(","));
    }

    entries.push({ name: "metadata.csv", data: "\uFEFF" + csvLines.join("\n") });
    const readme =
      `RINGKASAN EKSPOR DATA UJI KERUSAKAN JALAN\n` +
      `==========================================\n` +
      `Waktu Ekspor       : ${new Date().toISOString()}\n` +
      `Total Citra        : ${rows.length}\n` +
      `Kelompok Dataset   : ${countsGrp.Dataset || 0}\n` +
      `Kelompok Pembanding: ${countsGrp.Pembanding || 0}\n\n` +
      `Sebaran Kelas:\n` +
      Object.entries(countsCls).map(([k, v]) => `- ${k}: ${v} citra`).join("\n") +
      `\n\nStruktur Folder:\n- images/      : File citra asli\n- labels/      : Label kelas per citra (.txt)\n- metadata.csv : Tabel koordinat GPS, akurasi, kelas, waktu, dan tautan Google Maps\n`;
    entries.push({ name: "README.txt", data: readme });

    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const zipName = `dataset_kerusakan_jalan_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.zip`;
    const blob = buildZipBlob(entries);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = zipName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    st.textContent = `Berhasil mengunduh: ${zipName} (${(blob.size / 1024).toFixed(1)} KB)`;
    st.classList.remove("hidden");
  } catch (err) {
    st.textContent = `Gagal ekspor: ${err.message}`;
    st.classList.remove("hidden");
  } finally {
    $("btnExportZip").disabled = false;
    $("btnExportZip").textContent = "Unduh Dataset ZIP";
  }
});

checkModelStatus();
loadCaptures();
