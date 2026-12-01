(() => {
  'use strict';

  /* ===== 設定 ===== */
  const BASE_URL = 'https://search3958.github.io/newtab/bgimg/zip/';
  const INDEX_URL = `${BASE_URL}index.txt`;
  const DB_NAME = 'WallpaperDB';
  const STORE_NAME = 'images';
  const DB_VERSION = 1;

  const AD_CLIENT = 'ca-pub-6151036058675874';
  const AD_SLOT = '3695134123';

  // URL に ?from=saetab があるときだけ現在の壁紙を表示する
  const SHOW_CURRENT = new URLSearchParams(location.search).get('from') === 'saetab';

  /* ===== DOM ===== */
  const $ = (id) => document.getElementById(id);
  const el = {
    title: $('app-title'),
    backBtn: $('back-button'),
    themeBtn: $('theme-random-button'),
    home: $('view-home'),
    gallery: $('view-gallery'),
    currentCard: $('current-card'),
    currentImage: $('current-wallpaper-image'),
    currentName: $('current-wallpaper-name'),
    currentMeta: $('current-wallpaper-meta'),
    uploadBtn: $('upload-button'),
    fileInput: $('file-input'),
    indexStatus: $('index-status'),
    categoryGrid: $('category-grid'),
    galleryStatus: $('gallery-status'),
    progressBar: $('progress-bar'),
    progressText: $('progress-text'),
    imageGrid: $('image-grid'),
    homeAd: $('home-ad'),
    galleryAd: $('gallery-ad'),
    modal: $('modal'),
    modalTitle: $('modal-title'),
    modalText: $('modal-text'),
    modalActions: $('modal-actions'),
  };

  /* ===== 状態 ===== */
  let categories = [];
  let currentCategory = null;
  let galleryImages = [];
  let previewObjectUrl = null;
  const zipCache = new Map();   // カテゴリ名 -> Promise<images>
  const zipLoaded = new Set();  // 読み込み完了したカテゴリ名

  const stripExt = (name) => name.replace(/\.[^/.]+$/, '');
  const toMB = (n) => (n / 1048576).toFixed(1);

  /* ===== IndexedDB ===== */
  let dbPromise = null;

  function openDB() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE_NAME)) {
            req.result.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error);
        };
      });
    }
    return dbPromise;
  }

  async function idbRun(mode, operate) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = operate(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  const idbGet = (key) => idbRun('readonly', (s) => s.get(key));
  const idbPut = (key, value) => idbRun('readwrite', (s) => s.put(value, key));
  const idbDel = (key) => idbRun('readwrite', (s) => s.delete(key));

  /* ===== 壁紙の設定（保存形式は従来どおり） ===== */
  async function applyFixedWallpaper(kind, image) {
    const record = { name: image.name };
    if (kind === 'newtab') {
      record.light = image.lightBlob;
      if (image.darkBlob) record.dark = image.darkBlob;
    } else if (kind === 'light') {
      record.light = image.lightBlob;
    } else {
      record.dark = image.darkBlob;
    }
    await idbPut(kind, record);
    await Promise.all(
      ['newtab', 'light', 'dark', 'newtabRandom']
        .filter((k) => k !== kind)
        .map(idbDel)
    );
  }

  async function saveRandomSet(source, name, wallpapers) {
    if (!wallpapers.length) throw new Error('保存できる画像がありません。');
    await idbPut('newtabRandom', { mode: 'random', source, name, wallpapers });
    await Promise.all(['newtab', 'light', 'dark'].map(idbDel));
  }

  async function refreshPreview() {
    if (!SHOW_CURRENT) return;

    const set = await idbGet('newtabRandom');
    let blob = null;
    let name = 'デフォルト';
    let meta = '標準の壁紙を表示';

    if (set?.wallpapers?.length) {
      const first = set.wallpapers[0];
      blob = first.light || first.dark;
      name = set.name || 'ランダム壁紙';
      const sourceLabel = set.source === 'upload' ? 'アップロード画像' : 'テーマ';
      meta = `${sourceLabel}・${set.wallpapers.length}枚からランダム`;
    } else {
      const labels = { newtab: 'カスタム壁紙', light: 'ライトテーマ壁紙', dark: 'ダークテーマ壁紙' };
      for (const key of ['newtab', 'light', 'dark']) {
        const data = await idbGet(key);
        if (data && (data.light || data.dark)) {
          blob = data.light || data.dark;
          name = data.name || labels[key];
          meta = '固定表示';
          break;
        }
      }
    }

    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = blob ? URL.createObjectURL(blob) : null;
    el.currentImage.style.backgroundImage = previewObjectUrl ? `url("${previewObjectUrl}")` : 'none';
    el.currentName.textContent = name;
    el.currentMeta.textContent = meta;
  }

  /* ===== index.txt の取得 ===== */
  // 形式: "3958ガラス.zip:logo1.webp"
  async function loadIndex() {
    const res = await fetch(INDEX_URL, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`index.txt HTTP ${res.status}`);
    const text = (await res.text()).replace(/^\uFEFF/, '');

    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes(':'))
      .map((line) => {
        const i = line.indexOf(':');
        const zipName = line.slice(0, i).trim();
        const previewName = line.slice(i + 1).trim();
        const name = zipName.replace(/\.zip$/i, '');
        return {
          name,
          zipUrl: BASE_URL + encodeURIComponent(zipName),
          previewUrl: `${BASE_URL}${encodeURIComponent(name)}/${encodeURIComponent(previewName)}`,
        };
      });
  }

  /* ===== ZIP のダウンロードと解凍 ===== */
  function setProgress(percent, text) {
    el.progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
    el.progressText.textContent = text;
  }

  function downloadZip(url) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = (e) => {
        if (e.lengthComputable) {
          setProgress((e.loaded / e.total) * 90, `${toMB(e.loaded)} / ${toMB(e.total)} MB`);
        } else {
          setProgress(0, `${toMB(e.loaded)} MB ダウンロード中`);
        }
      };
      xhr.onload = () => {
        if (xhr.status === 200) resolve(xhr.response);
        else reject(new Error(`HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error('ネットワークエラー'));
      xhr.send();
    });
  }

  async function parseZip(buffer) {
    setProgress(92, '解凍中');
    const zip = await JSZip.loadAsync(buffer);

    const entries = new Map();
    zip.forEach((path, entry) => {
      if (entry.dir) return;
      const base = path.split('/').pop();
      if (base.startsWith('.') || path.startsWith('__MACOSX')) return;
      if (!/\.(png|webp)$/i.test(base)) return;
      entries.set(path, entry);
    });

    const lightPaths = [...entries.keys()].filter((p) => !p.split('/').pop().includes('_dark'));

    setProgress(95, 'サムネイル準備中');
    const images = await Promise.all(
      lightPaths.map(async (path) => {
        const darkPath = path.replace(/(\.[^./]+)$/, '_dark$1');
        const [lightBlob, darkBlob] = await Promise.all([
          entries.get(path).async('blob'),
          entries.has(darkPath) ? entries.get(darkPath).async('blob') : null,
        ]);
        return {
          name: path.split('/').pop(),
          lightBlob,
          darkBlob,
          lightUrl: URL.createObjectURL(lightBlob),
          darkUrl: darkBlob ? URL.createObjectURL(darkBlob) : null,
        };
      })
    );

    images.sort((a, b) => a.name.localeCompare(b.name, 'ja', { numeric: true }));
    setProgress(100, '完了');
    return images;
  }

  function loadZip(cat) {
    if (!zipCache.has(cat.name)) {
      const p = downloadZip(cat.zipUrl)
        .then(parseZip)
        .catch((err) => {
          zipCache.delete(cat.name); // 失敗したら次回再試行できるように
          throw err;
        });
      zipCache.set(cat.name, p);
    }
    return zipCache.get(cat.name);
  }

  /* ===== 広告 ===== */
  // 表示中の枠に ins を作ってから push する。
  // 非表示の枠に push すると幅 0 として扱われ、広告が入らないことがあるため。
  function mountAd(container) {
    if (!container || container.querySelector('ins')) return;

    const ins = document.createElement('ins');
    ins.className = 'adsbygoogle';
    ins.style.display = 'block';
    ins.dataset.adClient = AD_CLIENT;
    ins.dataset.adSlot = AD_SLOT;
    ins.dataset.adFormat = 'auto';
    ins.dataset.fullWidthResponsive = 'true';
    container.append(ins);

    requestAnimationFrame(() => {
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
      } catch (e) {
        console.warn('広告の読み込みに失敗:', e);
      }
    });
  }

  /* ===== ギャラリーの表示切り替え（下からフェード） ===== */
  function setGalleryOpen(open) {
    el.gallery.classList.toggle('active', open);
    el.gallery.inert = !open;
    el.gallery.setAttribute('aria-hidden', String(!open));
    if (open) mountAd(el.galleryAd);
  }

  /* ===== カテゴリ一覧 ===== */
  function renderCategories() {
    const frag = document.createDocumentFragment();
    categories.forEach((cat) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'category-card state';

      const img = document.createElement('img');
      img.src = cat.previewUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', () => card.classList.add('no-preview'));

      const label = document.createElement('span');
      label.textContent = cat.name;

      card.append(img, label);
      card.addEventListener('click', () => openCategory(cat));
      frag.append(card);
    });
    el.categoryGrid.replaceChildren(frag);
  }

  /* ===== ギャラリー ===== */
  async function openCategory(cat) {
    currentCategory = cat;
    galleryImages = [];
    el.imageGrid.replaceChildren();
    el.gallery.scrollTop = 0;
    el.title.textContent = cat.name;
    el.backBtn.hidden = false;
    el.themeBtn.hidden = false;
    el.themeBtn.disabled = false;
    setGalleryOpen(true);

    const cached = zipLoaded.has(cat.name);
    el.galleryStatus.hidden = cached;
    setProgress(0, '準備中');

    try {
      const images = await loadZip(cat);
      zipLoaded.add(cat.name);
      if (currentCategory !== cat) return; // 途中で戻った場合は描画しない
      galleryImages = images;
      renderImages(images);
      el.galleryStatus.hidden = true;
    } catch (e) {
      console.error(e);
      if (currentCategory === cat) {
        el.galleryStatus.hidden = false;
        setProgress(0, `読み込みに失敗しました（${e.message}）`);
      }
    }
  }

  function renderImages(images) {
    const frag = document.createDocumentFragment();
    images.forEach((img) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'image-tile state';
      tile.title = img.name;
      tile.setAttribute('aria-label', img.name);
      tile.style.backgroundImage = `url("${img.lightUrl}")`;

      if (img.darkUrl) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'ダーク対応';
        tile.append(badge);

        tile.addEventListener('mouseenter', () => {
          tile.style.backgroundImage = `url("${img.darkUrl}")`;
        });
        tile.addEventListener('mouseleave', () => {
          tile.style.backgroundImage = `url("${img.lightUrl}")`;
        });
      }

      tile.addEventListener('click', () => openActionSheet(img));
      frag.append(tile);
    });
    el.imageGrid.replaceChildren(frag);
  }

  /* ===== モーダル ===== */
  function showModal({ title, text = '', items }) {
    el.modalTitle.textContent = title;
    el.modalText.textContent = text;
    el.modalActions.replaceChildren(...items.map(createItem));

    el.modal.classList.add('open');
    el.modal.setAttribute('aria-hidden', 'false');
    el.modalActions.querySelector('button')?.focus();
  }

  function closeModal() {
    el.modal.classList.remove('open');
    el.modal.setAttribute('aria-hidden', 'true');
  }

  function showMessage(title, text) {
    showModal({ title, text, items: [{ label: '閉じる', primary: true }] });
  }

  // item.options があればプルダウン、なければ通常のボタン
  function createItem(item) {
    if (item.options) return createDropdown(item);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = item.primary ? 'sheet-action primary state' : 'sheet-action state';
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      closeModal();
      item.onClick?.();
    });
    return btn;
  }

  function createDropdown(item) {
    const wrap = document.createElement('div');

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'sheet-action state';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.append(item.label);

    const chevron = document.createElement('span');
    chevron.className = 'chevron';
    chevron.setAttribute('aria-hidden', 'true');
    toggle.append(chevron);

    const menu = document.createElement('div');
    menu.className = 'dropdown-menu';
    menu.hidden = true;

    item.options.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sheet-option state';
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        closeModal();
        opt.onClick?.();
      });
      menu.append(btn);
    });

    toggle.addEventListener('click', () => {
      const willOpen = menu.hidden;
      menu.hidden = !willOpen;
      toggle.setAttribute('aria-expanded', String(willOpen));
    });

    wrap.append(toggle, menu);
    return wrap;
  }

  function openActionSheet(img) {
    const items = [{ label: 'Newtabに設定', onClick: () => runAction('newtab', img) }];

    if (img.darkUrl) {
      items.push({ label: 'ライトテーマに設定', onClick: () => runAction('light', img) });
      items.push({ label: 'ダークテーマに設定', onClick: () => runAction('dark', img) });
      items.push({
        label: 'クレジット付きでダウンロード',
        options: [
          { label: 'ライト版', onClick: () => runAction('download', img, 'light') },
          { label: 'ダーク版', onClick: () => runAction('download', img, 'dark') },
        ],
      });
    } else {
      items.push({
        label: 'クレジット付きでダウンロード（ライト版）',
        onClick: () => runAction('download', img, 'light'),
      });
    }

    showModal({
      title: stripExt(img.name),
      text: img.darkUrl ? 'ライト・ダーク両対応の壁紙' : 'ライト画像のみの壁紙',
      items,
    });
  }

  function downloadImage(img, variant) {
    const blob = variant === 'dark' ? img.darkBlob : img.lightBlob;
    if (!blob) throw new Error('指定の画像データがありません。');

    const dot = img.name.lastIndexOf('.');
    const base = img.name.slice(0, dot);
    const ext = img.name.slice(dot);
    const suffix = variant === 'dark' ? '_dark' : '';
    const fileName = `${base}${suffix}_credit${ext}`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function runAction(action, img, variant = 'light') {
    try {
      let title = '完了';
      let message = '処理が完了しました。';

      switch (action) {
        case 'newtab':
          await applyFixedWallpaper('newtab', img);
          title = '設定完了';
          message = `Newtab用の壁紙を${img.darkUrl ? 'ライト・ダーク両方' : 'ライトのみ'}で設定しました。`;
          break;
        case 'light':
          await applyFixedWallpaper('light', img);
          title = '設定完了';
          message = 'ライトテーマ用の壁紙を設定しました。';
          break;
        case 'dark':
          await applyFixedWallpaper('dark', img);
          title = '設定完了';
          message = 'ダークテーマ用の壁紙を設定しました。';
          break;
        case 'download':
          downloadImage(img, variant);
          title = 'ダウンロード完了';
          message = `${variant === 'dark' ? 'ダーク版' : 'ライト版'}をダウンロードしました。\n使用時には必ずクレジット表示（Sentaro および search3958.github.io）をお願いします。`;
          break;
      }

      await refreshPreview();
      showMessage(title, message);
    } catch (e) {
      console.error(`アクション ${action} 実行エラー:`, e);
      showMessage('エラー', `処理中にエラーが発生しました: ${e.message || e}`);
    }
  }

  /* ===== イベント ===== */
  el.backBtn.addEventListener('click', () => {
    currentCategory = null;
    el.title.textContent = '壁紙を選択';
    el.backBtn.hidden = true;
    el.themeBtn.hidden = true;
    setGalleryOpen(false);
  });

  el.themeBtn.addEventListener('click', async () => {
    if (!currentCategory) return;
    const wallpapers = galleryImages
      .filter((img) => img.lightBlob || img.darkBlob)
      .map((img) => ({
        name: img.name,
        light: img.lightBlob || img.darkBlob,
        dark: img.darkBlob || null,
      }));
    if (!wallpapers.length) return;

    el.themeBtn.disabled = true;
    try {
      await saveRandomSet('theme', currentCategory.name, wallpapers);
      await refreshPreview();
      showMessage(
        'テーマを設定しました',
        `「${currentCategory.name}」の${wallpapers.length}枚から、Newtabを開くたびにランダムで表示します。`
      );
    } catch (e) {
      console.error('テーマ設定エラー:', e);
      showMessage('エラー', 'テーマの保存中にエラーが発生しました。');
    } finally {
      el.themeBtn.disabled = false;
    }
  });

  el.uploadBtn.addEventListener('click', () => el.fileInput.click());

  el.fileInput.addEventListener('change', async () => {
    const files = [...el.fileInput.files];
    el.fileInput.value = '';
    if (!files.length) return;

    if (files.some((f) => !f.type.startsWith('image/'))) {
      showMessage('エラー', '画像ファイルを選択してください。');
      return;
    }

    try {
      const name = files.length === 1 ? files[0].name : `アップロードした画像（${files.length}枚）`;
      await saveRandomSet(
        'upload',
        name,
        files.map((f) => ({ name: f.name, light: f, dark: null }))
      );
      await refreshPreview();
      showMessage('アップロード完了', `${files.length}枚の画像を保存しました。Newtabを開くたびにランダムで表示します。`);
    } catch (e) {
      console.error('アップロードエラー:', e);
      showMessage('エラー', 'アップロード中にエラーが発生しました。');
    }
  });

  el.modal.addEventListener('click', (e) => {
    if (e.target === el.modal) closeModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModal();
  });

  /* ===== 初期化 ===== */
  async function init() {
    el.currentCard.hidden = !SHOW_CURRENT;
    refreshPreview().catch((e) => console.error('プレビュー更新エラー:', e));
    mountAd(el.homeAd);

    try {
      categories = await loadIndex();
      if (!categories.length) throw new Error('カテゴリがありません');
      renderCategories();
      el.indexStatus.hidden = true;
    } catch (e) {
      console.error('index.txt の読み込みに失敗:', e);
      el.indexStatus.textContent = 'カテゴリの読み込みに失敗しました。';
      el.indexStatus.classList.add('error');
    }
  }

  init();
})();