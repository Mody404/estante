const DEFAULT_SERVER = "http://192.168.1.123:13378";
const settings = loadSettings();

const loginScreen = document.querySelector("#login");
const libraryScreen = document.querySelector("#library");
const readerScreen = document.querySelector("#reader");
const loginForm = document.querySelector("#login-form");
const loginError = document.querySelector("#login-error");
const grid = document.querySelector("#grid");
const continueRow = document.querySelector("#continue");
const continueWrap = document.querySelector("#continue-wrap");
const statusLine = document.querySelector("#status");
const gridTitle = document.querySelector("#grid-title");
const gridCount = document.querySelector("#grid-count");
const libraryName = document.querySelector("#library-name");
const libraryChips = document.querySelector("#libraries");
const searchInput = document.querySelector("#search");

const state = {
  libraries: [],
  libraryId: localStorage.getItem("estante-library") || "",
  page: 0,
  total: 0,
  loading: false,
  done: false,
  query: "",
  searchTimer: 0,
};

const reader = {
  item: null,
  book: null,
  rendition: null,
  pdfUrl: "",
  cfi: "",
  percent: null,
  saveTimer: 0,
};

applyChromeTheme(settings.theme);
boot();

function loadSettings() {
  try {
    return Object.assign(
      { theme: "papel", fontSize: 110, font: "serif" },
      JSON.parse(localStorage.getItem("estante-settings") || "{}")
    );
  } catch (error) {
    return { theme: "papel", fontSize: 110, font: "serif" };
  }
}

function saveSettings() {
  localStorage.setItem("estante-settings", JSON.stringify(settings));
}

function applyChromeTheme(theme) {
  document.documentElement.dataset.theme = theme === "noche" ? "noche" : "papel";
}

function isNative() {
  return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
}

function libraryServer() {
  return (localStorage.getItem("estante-server") || DEFAULT_SERVER).replace(/\/$/, "");
}

function authHeaders(extra) {
  const headers = Object.assign({}, extra || {});
  if (isNative()) {
    const token = localStorage.getItem("estante-token") || "";
    if (token) headers.Authorization = "Bearer " + token;
  }
  return headers;
}

async function boot() {
  const savedUser = localStorage.getItem("estante-user");
  if (savedUser) document.querySelector("#username").value = savedUser;
  const savedServer = localStorage.getItem("estante-server");
  if (savedServer) document.querySelector("#server").value = savedServer;
  if (isNative()) {
    if (!localStorage.getItem("estante-token")) {
      show(loginScreen);
      return;
    }
    const session = await api("/api/authorize");
    if (!session.ok) {
      localStorage.removeItem("estante-token");
      show(loginScreen);
      return;
    }
    await openLibrary();
    return;
  }
  const session = await request("/auth/session");
  if (!session.ok) {
    show(loginScreen);
    return;
  }
  await openLibrary();
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  const payload = {
    server: document.querySelector("#server").value.trim() || DEFAULT_SERVER,
    username: document.querySelector("#username").value.trim(),
    password: document.querySelector("#password").value,
  };
  localStorage.setItem("estante-server", payload.server);
  let result;
  if (isNative()) {
    result = await request(payload.server.replace(/\/$/, "") + "/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ username: payload.username, password: payload.password }),
    });
    const token = result.data && result.data.user && result.data.user.token;
    if (result.ok && token) localStorage.setItem("estante-token", token);
    else if (result.ok) result = { ok: false, data: { error: "El servidor no devolvió una sesión" } };
  } else {
    result = await request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  }
  if (!result.ok) {
    loginError.hidden = false;
    loginError.textContent = (result.data && result.data.error) || "No pude entrar";
    return;
  }
  localStorage.setItem("estante-user", payload.username);
  document.querySelector("#password").value = "";
  await openLibrary();
});

document.querySelector("#logout").addEventListener("click", async () => {
  localStorage.removeItem("estante-token");
  if (!isNative()) await request("/auth/logout");
  show(loginScreen);
});

searchInput.addEventListener("input", () => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => {
    state.query = searchInput.value.trim();
    resetGrid();
    if (state.query.length >= 2) searchBooks();
    else loadPage();
  }, 280);
});

document.querySelector("#close-reader").addEventListener("click", closeReader);
document.querySelector("#prev-page").addEventListener("click", () => turn(-1));
document.querySelector("#next-page").addEventListener("click", () => turn(1));
document.querySelector("#open-tools").addEventListener("click", () => {
  document.querySelector("#panel").hidden = !document.querySelector("#panel").hidden;
});
document.querySelector("#font-down").addEventListener("click", () => changeFont(-10));
document.querySelector("#font-up").addEventListener("click", () => changeFont(10));
document.querySelector("#highlight").addEventListener("click", highlightSelection);
document.querySelector("#mark-read").addEventListener("click", markFinished);
document.querySelector("#add-mark").addEventListener("click", addBookmark);
document.querySelector("#find-form").addEventListener("submit", (event) => {
  event.preventDefault();
  findInBook(document.querySelector("#find-query").value.trim());
});

document.querySelectorAll("[data-theme]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.theme = button.dataset.theme;
    saveSettings();
    applyReaderTheme();
  });
});
document.querySelectorAll("[data-font]").forEach((button) => {
  button.addEventListener("click", () => {
    settings.font = button.dataset.font;
    saveSettings();
    applyReaderTheme();
  });
});
document.querySelectorAll(".panel-tabs button").forEach((button) => {
  button.addEventListener("click", () => showPane(button.dataset.tab));
});

const observer = new IntersectionObserver((entries) => {
  if (entries.some((entry) => entry.isIntersecting)) loadPage();
});
observer.observe(document.querySelector("#sentinel"));

window.addEventListener("resize", () => {
  const stage = document.querySelector("#stage");
  if (reader.rendition && stage) reader.rendition.resize(stage.clientWidth, stage.clientHeight);
});
document.addEventListener("keydown", (event) => {
  if (readerScreen.hidden) return;
  if (event.key === "ArrowRight") turn(1);
  if (event.key === "ArrowLeft") turn(-1);
  if (event.key === "Escape") closeReader();
});

async function openLibrary() {
  show(libraryScreen);
  statusLine.textContent = "Cargando la biblioteca…";
  const result = await api("/api/libraries");
  if (!result.ok) {
    statusLine.textContent = result.data.error || "No pude leer las bibliotecas";
    if (result.status === 401) show(loginScreen);
    return;
  }
  state.libraries = (result.data.libraries || []).filter((item) => item.mediaType !== "podcast");
  if (!state.libraries.length) {
    statusLine.textContent = "No hay una biblioteca de libros";
    return;
  }
  if (!state.libraries.some((item) => item.id === state.libraryId)) {
    state.libraryId = state.libraries[0].id;
  }
  renderLibraries();
  resetGrid();
  loadContinue();
  loadPage();
}

function renderLibraries() {
  libraryChips.replaceChildren();
  state.libraries.forEach((library) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = library.name;
    button.className = library.id === state.libraryId ? "on" : "";
    button.addEventListener("click", () => {
      state.libraryId = library.id;
      localStorage.setItem("estante-library", library.id);
      searchInput.value = "";
      state.query = "";
      renderLibraries();
      resetGrid();
      loadContinue();
      loadPage();
    });
    libraryChips.append(button);
  });
  const current = state.libraries.find((item) => item.id === state.libraryId);
  libraryName.textContent = current ? current.name : "Biblioteca";
}

function resetGrid() {
  state.page = 0;
  state.total = 0;
  state.done = false;
  state.loading = false;
  grid.replaceChildren();
  gridTitle.textContent = state.query ? "Resultados" : "Recién añadidos";
  gridCount.textContent = "";
}

async function loadContinue() {
  const result = await api("/api/me/items-in-progress?limit=20");
  continueRow.replaceChildren();
  if (!result.ok) {
    continueWrap.hidden = true;
    return;
  }
  const items = (result.data.libraryItems || result.data.items || result.data || [])
    .filter((item) => item && ebookKind(item) && item.libraryId === state.libraryId);
  continueWrap.hidden = items.length === 0;
  items.forEach((item) => continueRow.append(bookCard(item)));
}

async function loadPage() {
  if (state.loading || state.done || !state.libraryId || state.query) return;
  state.loading = true;
  statusLine.textContent = "Cargando…";
  const params = new URLSearchParams({
    limit: "40",
    page: String(state.page),
    sort: "addedAt",
    desc: "1",
    filter: "ebooks",
  });
  const result = await api("/api/libraries/" + state.libraryId + "/items?" + params);
  state.loading = false;
  if (!result.ok) {
    statusLine.textContent = result.data.error || "No pude cargar los libros";
    return;
  }
  const batch = (result.data.results || []).filter((item) => ebookKind(item));
  state.total = result.data.total || 0;
  batch.forEach((item) => grid.append(bookCard(item)));
  state.page += 1;
  const shown = grid.children.length;
  gridCount.textContent = state.total ? shown + " de " + state.total : "";
  state.done = batch.length === 0 || (state.total > 0 && shown >= state.total);
  statusLine.textContent = "";
  const sentinel = document.querySelector("#sentinel");
  if (!state.done && sentinel.getBoundingClientRect().top < window.innerHeight + 80) {
    loadPage();
  }
}

async function searchBooks() {
  statusLine.textContent = "Buscando…";
  const params = new URLSearchParams({ q: state.query, limit: "40" });
  const result = await api("/api/libraries/" + state.libraryId + "/search?" + params);
  grid.replaceChildren();
  if (!result.ok) {
    statusLine.textContent = result.data.error || "La búsqueda falló";
    return;
  }
  const list = result.data.book || result.data.results || [];
  const books = list.filter((item) => item && item.media && ebookKind(item));
  books.forEach((item) => grid.append(bookCard(item)));
  gridCount.textContent = books.length ? books.length + " encontrados" : "Nada con ese texto";
  statusLine.textContent = "";
  state.done = true;
}

function bookCard(item) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "card";
  const cover = document.createElement("div");
  cover.className = "cover";
  const letter = document.createElement("span");
  letter.textContent = titleOf(item).slice(0, 1);
  const image = document.createElement("img");
  image.alt = "";
  cover.append(image, letter);
  mediaFetch("/api/items/" + encodeURIComponent(item.id) + "/cover").then(async (response) => {
    if (!response.ok) {
      image.remove();
      return;
    }
    image.src = URL.createObjectURL(await response.blob());
  }).catch(() => image.remove());
  const heading = document.createElement("h3");
  heading.textContent = titleOf(item);
  const by = document.createElement("p");
  by.textContent = authorsOf(item);
  const badge = document.createElement("p");
  badge.className = "badge";
  badge.textContent = ebookKind(item);
  button.append(cover, heading, by, badge);
  button.addEventListener("click", () => openBook(item));
  return button;
}

async function openBook(item) {
  closeReader(false);
  reader.item = item;
  show(readerScreen);
  document.querySelector("#reader-loading").hidden = false;
  document.querySelector("#reader-title").textContent = titleOf(item);
  document.querySelector("#progress-label").textContent = "Abriendo…";
  document.querySelector("#panel").hidden = true;
  const kind = ebookKind(item);
  const progress = await api("/api/me/progress/" + encodeURIComponent(item.id));
  const saved = progress.ok ? progress.data : {};
  if (kind === "pdf") {
    await openPdf(item);
    return;
  }
  await openEpub(item, saved.ebookLocation || "");
}

async function openEpub(item, startCfi) {
  const response = await mediaFetch("/api/items/" + encodeURIComponent(item.id) + "/ebook");
  if (!response.ok) {
    failOpen("No pude descargar el epub");
    return;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < 500) {
    failOpen("El archivo no es un epub");
    return;
  }
  const book = ePub();
  reader.book = book;
  try {
    await book.open(buffer);
  } catch (error) {
    failOpen("No pude abrir el epub");
    return;
  }
  const viewer = document.querySelector("#viewer");
  viewer.hidden = false;
  document.querySelector("#pdf-frame").hidden = true;
  const rendition = book.renderTo(viewer, {
    width: "100%",
    height: "100%",
    flow: "paginated",
    spread: "auto",
    minSpreadWidth: 900,
  });
  reader.rendition = rendition;
  rendition.hooks.content.register((contents) => {
    contents.document.addEventListener("click", (event) => {
      const selection = contents.window.getSelection();
      if (selection && !selection.isCollapsed) return;
      const width = contents.documentElement.clientWidth || window.innerWidth;
      if (event.clientX < width * 0.28) rendition.prev();
      else if (event.clientX > width * 0.72) rendition.next();
      else readerScreen.classList.toggle("chrome-hidden");
    });
  });
  applyReaderTheme();
  rendition.on("relocated", (location) => {
    reader.cfi = location.start.cfi;
    const percent = location.start.percentage;
    reader.percent = typeof percent === "number" ? percent : null;
    const chapter = chapterName(book.navigation && book.navigation.toc, location.start.href);
    const label = reader.percent == null ? chapter : Math.round(reader.percent * 100) + "% · " + chapter;
    document.querySelector("#progress-label").textContent = label || " ";
    scheduleSave();
  });
  rendition.on("rendered", () => restoreHighlights());
  try {
    await rendition.display(startCfi || undefined);
  } catch (error) {
    await rendition.display();
  }
  document.querySelector("#reader-loading").hidden = true;
  book.locations.generate(1200).catch(() => {});
  renderToc();
  renderBookmarks();
}

async function openPdf(item) {
  const response = await mediaFetch("/api/items/" + encodeURIComponent(item.id) + "/ebook");
  if (!response.ok) {
    failOpen("No pude descargar el pdf");
    return;
  }
  const blob = await response.blob();
  reader.pdfUrl = URL.createObjectURL(blob);
  const frame = document.querySelector("#pdf-frame");
  frame.hidden = false;
  frame.src = reader.pdfUrl;
  document.querySelector("#viewer").hidden = true;
  document.querySelector("#reader-loading").hidden = true;
  document.querySelector("#progress-label").textContent = "PDF";
}

function failOpen(message) {
  document.querySelector("#reader-loading").hidden = false;
  document.querySelector("#reader-loading").textContent = message;
}

function turn(direction) {
  if (!reader.rendition) return;
  if (direction < 0) reader.rendition.prev();
  else reader.rendition.next();
}

function applyReaderTheme() {
  applyChromeTheme(settings.theme);
  document.querySelectorAll("[data-theme]").forEach((button) => {
    button.classList.toggle("on", button.dataset.theme === settings.theme);
  });
  document.querySelectorAll("[data-font]").forEach((button) => {
    button.classList.toggle("on", button.dataset.font === settings.font);
  });
  if (!reader.rendition) return;
  const themes = {
    papel: ["#f3ead7", "#24180f"],
    noche: ["#141210", "#efe6d6"],
    tinta: ["#f7f4ef", "#1a1a1a"],
  };
  const pair = themes[settings.theme] || themes.papel;
  const family = settings.font === "sans"
    ? "Avenir Next, Segoe UI, sans-serif"
    : "Palatino, Iowan Old Style, Georgia, serif";
  reader.rendition.themes.default({
    body: {
      background: pair[0],
      color: pair[1],
      "font-family": family,
      "line-height": "1.55",
    },
  });
  reader.rendition.themes.fontSize(settings.fontSize + "%");
}

function changeFont(delta) {
  settings.fontSize = Math.min(170, Math.max(90, settings.fontSize + delta));
  saveSettings();
  applyReaderTheme();
}

function scheduleSave() {
  clearTimeout(reader.saveTimer);
  reader.saveTimer = setTimeout(saveProgress, 1200);
}

async function saveProgress(finished) {
  if (!reader.item || !reader.cfi) return;
  const percent = reader.percent == null ? undefined : reader.percent;
  const done = finished === true || (typeof percent === "number" && percent >= 0.98);
  await api("/api/me/progress/" + encodeURIComponent(reader.item.id), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ebookLocation: reader.cfi,
      ebookProgress: percent,
      progress: percent,
      isFinished: done,
    }),
  });
}

async function markFinished() {
  reader.percent = 1;
  await saveProgress(true);
  document.querySelector("#progress-label").textContent = "Leído";
}

function chapterName(toc, href) {
  const target = String(href || "").split("#")[0];
  const walk = (nodes, depth) => {
    for (const node of nodes || []) {
      const own = String(node.href || "").split("#")[0];
      if (own && (target.endsWith(own) || own.endsWith(target))) return node.label || "";
      const nested = walk(node.subitems, depth + 1);
      if (nested) return nested;
    }
    return "";
  };
  return walk(toc, 0).replace(/\s+/g, " ").trim();
}

function renderToc() {
  const pane = document.querySelector('[data-pane="indice"]');
  pane.replaceChildren();
  const toc = (reader.book && reader.book.navigation && reader.book.navigation.toc) || [];
  const add = (nodes, depth) => {
    nodes.forEach((node) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toc-button" + (depth ? " sub" : "");
      button.textContent = node.label || "Capítulo";
      button.addEventListener("click", () => {
        if (reader.rendition && node.href) reader.rendition.display(node.href);
        document.querySelector("#panel").hidden = true;
      });
      pane.append(button);
      if (node.subitems) add(node.subitems, depth + 1);
    });
  };
  add(toc, 0);
  if (!pane.children.length) pane.textContent = "Este libro no trae índice.";
}

async function findInBook(query) {
  const hits = document.querySelector("#find-hits");
  hits.replaceChildren();
  if (!reader.book || query.length < 2) return;
  const results = await reader.book.search(query);
  if (!results || !results.length) {
    hits.textContent = "No aparece en el libro.";
    return;
  }
  results.slice(0, 30).forEach((result) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "hit";
    button.textContent = result.excerpt || "Coincidencia";
    button.addEventListener("click", () => {
      if (reader.rendition && result.cfi) reader.rendition.display(result.cfi);
      document.querySelector("#panel").hidden = true;
    });
    hits.append(button);
  });
}

function storageList(prefix) {
  const key = prefix + (reader.item ? reader.item.id : "");
  try {
    return { key, items: JSON.parse(localStorage.getItem(key) || "[]") };
  } catch (error) {
    return { key, items: [] };
  }
}

function addBookmark() {
  if (!reader.item || !reader.cfi) return;
  const stored = storageList("estante-mark-");
  stored.items.unshift({
    cfi: reader.cfi,
    label: document.querySelector("#progress-label").textContent || "Página",
  });
  localStorage.setItem(stored.key, JSON.stringify(stored.items.slice(0, 40)));
  renderBookmarks();
  showPane("marcas");
}

function renderBookmarks() {
  const box = document.querySelector("#marks");
  box.replaceChildren();
  const stored = storageList("estante-mark-");
  if (!stored.items.length) {
    box.textContent = "Todavía no hay páginas guardadas.";
    return;
  }
  stored.items.forEach((mark) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mark";
    button.textContent = mark.label;
    button.addEventListener("click", () => {
      if (reader.rendition) reader.rendition.display(mark.cfi);
      document.querySelector("#panel").hidden = true;
    });
    box.append(button);
  });
}

function highlightSelection() {
  if (!reader.rendition || !reader.item) return;
  const contents = reader.rendition.getContents();
  for (const content of contents) {
    const selection = content.window.getSelection();
    if (!selection || selection.isCollapsed) continue;
    const cfi = content.cfiFromRange(selection.getRangeAt(0));
    if (!cfi) continue;
    const stored = storageList("estante-hl-");
    stored.items.push({ cfi });
    localStorage.setItem(stored.key, JSON.stringify(stored.items));
    selection.removeAllRanges();
    restoreHighlights();
    return;
  }
}

function restoreHighlights() {
  if (!reader.rendition || !reader.item) return;
  const stored = storageList("estante-hl-");
  stored.items.forEach((mark) => {
    try {
      reader.rendition.annotations.highlight(mark.cfi, {}, () => {}, "hl", {
        fill: "#e2b657",
        "fill-opacity": "0.45",
      });
    } catch (error) {
      /* una marca vieja puede no coincidir con esta edición */
    }
  });
}

function closeReader(backToLibrary) {
  clearTimeout(reader.saveTimer);
  if (reader.cfi) saveProgress();
  if (reader.rendition) {
    reader.rendition.destroy();
    reader.rendition = null;
  }
  if (reader.book) {
    reader.book.destroy();
    reader.book = null;
  }
  if (reader.pdfUrl) {
    URL.revokeObjectURL(reader.pdfUrl);
    reader.pdfUrl = "";
    document.querySelector("#pdf-frame").src = "about:blank";
  }
  reader.item = null;
  reader.cfi = "";
  document.querySelector("#viewer").replaceChildren();
  document.querySelector("#reader-loading").textContent = "Abriendo el libro…";
  readerScreen.classList.remove("chrome-hidden");
  if (backToLibrary !== false) {
    show(libraryScreen);
    loadContinue();
  }
}

function showPane(name) {
  document.querySelectorAll(".panel-tabs button").forEach((button) => {
    button.classList.toggle("on", button.dataset.tab === name);
  });
  document.querySelectorAll(".pane").forEach((pane) => {
    pane.hidden = pane.dataset.pane !== name;
  });
  document.querySelector("#panel").hidden = false;
}

function show(screen) {
  loginScreen.hidden = screen !== loginScreen;
  libraryScreen.hidden = screen !== libraryScreen;
  readerScreen.hidden = screen !== readerScreen;
}

function titleOf(item) {
  return (item.media && item.media.metadata && item.media.metadata.title) || "Sin título";
}

function authorsOf(item) {
  const authors = (item.media && item.media.metadata && item.media.metadata.authors) || [];
  return authors.map((author) => (typeof author === "string" ? author : author.name)).filter(Boolean).join(", ");
}

function ebookKind(item) {
  const media = item.media || {};
  const format = String(media.ebookFormat || (media.ebookFile && media.ebookFile.ebookFormat) || "").toLowerCase();
  if (format.includes("pdf")) return "pdf";
  if (format.includes("epub")) return "epub";
  const filename = String(
    (media.ebookFile && media.ebookFile.metadata && media.ebookFile.metadata.filename) || ""
  ).toLowerCase();
  if (filename.endsWith(".pdf")) return "pdf";
  if (filename.endsWith(".epub")) return "epub";
  if (media.ebookFile) return "epub";
  return "";
}

async function api(path, options) {
  const opts = Object.assign({}, options);
  if (isNative()) {
    opts.headers = authHeaders(opts.headers);
    return request(libraryServer() + path, opts);
  }
  return request("/abs" + path, opts);
}

function mediaFetch(path) {
  if (isNative()) return fetch(libraryServer() + path, { headers: authHeaders() });
  return fetch("/abs" + path);
}

async function request(path, options) {
  try {
    const response = await fetch(path, options);
    const type = response.headers.get("content-type") || "";
    const data = type.includes("json") ? await response.json() : {};
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    return { ok: false, status: 0, data: { error: "Sin conexión con Estante" } };
  }
}
