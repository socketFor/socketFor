/* ================= Setu 图库 =================
 * 默认使用 Hugo 站内静态索引
 * 功能：关键词搜索 / 滚动加载 / 自定义 API / 本地配置持久化
 */

(function () {
    'use strict';

    /* ---------------- 预设 API ---------------- */
    var LOCAL_ID = 'local';

    var PRESETS = [
        {
            id: LOCAL_ID,
            name: '站内图库（默认）',
            desc: '本地搜索标题、作者、标签和 PID · 全年龄与 R18 索引'
        },
        {
            id: 'custom',
            name: '自定义',
            desc: '使用下方输入框中的 GET 接口地址'
        }
    ];

    var DEFAULT_CONFIG = {
        api: LOCAL_ID,
        num: 4,
        r18: false
    };

    /* ---------------- 配置读写 ---------------- */
    function loadConfig() {
        try {
            var saved = JSON.parse(localStorage.getItem('setu-config'));
            if (saved && saved.api) {
                // 旧版动态接口（lolicon / anosu）迁移到站内图库时，R18 开关
                // 需要用户重新确认，避免旧配置一加载就直接展示成人内容。
                var legacy = saved.api === 'lolicon' ||
                             saved.api.startsWith('https://image.anosu.top/');
                return {
                    api: legacy ? LOCAL_ID : saved.api,
                    num: Math.min(20, Math.max(1, parseInt(saved.num, 10) || DEFAULT_CONFIG.num)),
                    r18: legacy ? false : !!saved.r18
                };
            }
        } catch (e) { /* 忽略损坏的本地配置 */ }
        return Object.assign({}, DEFAULT_CONFIG);
    }

    function saveConfig(cfg) {
        localStorage.setItem('setu-config', JSON.stringify(cfg));
    }

    var config = loadConfig();

    /* ---------------- DOM 引用 ---------------- */
    var gallery = document.getElementById('gallery');
    var nullerr = document.getElementById('nullerr');
    var nullerrText = document.getElementById('nullerr-text');
    var loadingMore = document.getElementById('loading-more');
    var toastEl = document.getElementById('toast');
    var lightbox = document.getElementById('lightbox');
    var lightboxImg = document.getElementById('lightbox-img');
    var lightboxTitle = document.getElementById('lightbox-title');
    var lightboxAuthor = document.getElementById('lightbox-author');
    var lightboxOrigin = document.getElementById('lightbox-origin');
    var lightboxClose = document.getElementById('lightbox-close');
    var searchForm = document.getElementById('request-from');
    var refreshBtn = document.getElementById('refresh-btn');
    var settingsBtn = document.getElementById('settings-btn');
    var settingsModal = document.getElementById('settings-modal');
    var presetList = document.getElementById('preset-list');
    var customApiInput = document.getElementById('custom-api');
    var customNumInput = document.getElementById('custom-num');
    var r18Toggle = document.getElementById('r18-toggle');
    var saveApiBtn = document.getElementById('save-api');
    var resetApiBtn = document.getElementById('reset-api');

    var state = {
        keyword: '',
        loading: false,     // 加载锁，防止并发请求
        seq: 0,             // 批次序号：中断后使旧批次的完成回调失效
        controller: null    // 当前请求的 AbortController
    };

    var pendingImages = 0;        // 正在下载中的图片数
    var MAX_PENDING_IMAGES = 20;  // 未加载完成超过该数量时暂停加载新批次

    var ICON_EXTERNAL = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
    var ICON_CHECK = '<svg class="icon preset-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';

    /* ---------------- Toast 提示 ---------------- */
    var toastTimer = null;
    function toast(msg, type) {
        toastEl.textContent = msg;
        toastEl.className = 'toast show' + (type ? ' ' + type : '');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            toastEl.classList.remove('show');
        }, 2600);
    }

    /* ---------------- API 请求 ---------------- */

    var PIXIV_IMG_PROXY = 'i.pixiv.re';
    var PIXIV_IMG_PROXY_BAK = 'i.pixiv.cat';
    var localCatalogs = {}, remaining;

    // Only remember selected IDs. The deployed reserve remains the source of truth.
    var reserves = {};
    var addOnRefresh = false;

    async function addFromReserve(url, catalog, signal, expand) {
        var key = 'setu-selected:' + url;
        var saved = [];
        try {
            var ids = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(ids)) saved = ids;
        } catch (_) {}
        if (!expand && !saved.length && !reserves[url]) return [];
        try {
            if (!reserves[url]) {
                var response = await fetch(url.replace(/\.json$/, '-reserve.json'), {
                    signal: signal, cache: 'no-cache'
                });
                if (!response.ok) throw new Error('备用图库不可用');
                var rows = await response.json();
                if (!Array.isArray(rows)) throw new Error('备用图库格式错误');
                var known = new Set(catalog.map(function (item) { return item.pid; }));
                var pool = rows.filter(function (item) {
                    if (known.has(item.pid)) return false;
                    known.add(item.pid);
                    return true;
                });
                reserves[url] = {
                    selected: pool.filter(function (item) { return saved.includes(item.pid); }),
                    unused: pool.filter(function (item) { return !saved.includes(item.pid); })
                };
            }
        } catch (err) {
            if (signal.aborted) throw err;
            if (expand) toast('暂时没有备用图片，已重新排序');
            return [];
        }
        var reserve = reserves[url];
        if (!expand) return [];
        var added = reserve.unused.splice(0, 10);
        reserve.selected.unshift.apply(reserve.selected, added);
        try {
            localStorage.setItem(key, JSON.stringify(reserve.selected.map(function (item) { return item.pid; })));
        } catch (_) {}
        toast(added.length ? '本机新增 ' + added.length + ' 张' : '备用图片已用完，等待下次更新');
        return added;
    }

    async function fetchLocal(signal) {
        var expand = addOnRefresh;
        addOnRefresh = false;
        var adult = config.r18 === true;
        var galleryUrl = adult ? document.body.dataset.galleryR18 : document.body.dataset.gallery;
        if (!galleryUrl) throw new Error(adult ? '未配置站内 R18 图库索引' : '未配置站内图库索引');
        var catalog = localCatalogs[galleryUrl];
        if (!catalog) {
            var response = await fetch(galleryUrl, { signal: signal, cache: 'no-cache' });
            if (!response.ok) throw new Error('无法读取图库索引');
            catalog = await response.json();
            localCatalogs[galleryUrl] = catalog;
        }
        if (signal.aborted) throw new DOMException('取消加载', 'AbortError');
        if (!remaining) {
            var added = await addFromReserve(galleryUrl, catalog, signal, expand);
            if (signal.aborted) throw new DOMException('取消加载', 'AbortError');
            var reserve = reserves[galleryUrl];
            if (reserve) catalog = reserve.selected.concat(catalog).slice(0, 1000);
            var terms = state.keyword.toLowerCase().split(/\s+/);
            remaining = catalog.filter(function (item) {
                var text = [item.pid, item.title, item.author].concat(item.tags).join(' ').toLowerCase();
                return terms.every(function (term) { return text.includes(term); });
            });
            for (var i = remaining.length - 1; i > 0; i--) {
                var j = Math.floor(Math.random() * (i + 1));
                [remaining[i], remaining[j]] = [remaining[j], remaining[i]];
            }
            if (added.length) {
                var priority = new Set(added);
                remaining.sort(function (a, b) { return priority.has(b) - priority.has(a); });
            }
            document.getElementById('notice-text').textContent =
                (adult ? '站内 R18 图库 · 仅限成年人 · ' : '站内图库 · ') +
                catalog.length + ' 张' + (state.keyword ? ' · 匹配 ' + remaining.length + ' 张' : '') +
                ' · 换一批最多新增 10 张至本机';
        }
        return remaining.splice(0, config.num).map(function (item) {
            return {thumb: item.urls.small, regular: item.urls.regular || item.urls.original,
                    full: item.urls.original || item.urls.regular, title: item.title, author: item.author};
        });
    }

    /* 通用 GET 接口：{num} / {keyword} / {r18} 占位符，兼容 anosu / lolicon 返回格式 */
    async function fetchGeneric(apiUrl, signal) {
        var url = apiUrl
            .replace(/\{num\}/g, config.num)
            .replace(/\{keyword\}/g, encodeURIComponent(state.keyword))
            .replace(/\{r18\}/g, config.r18 ? 1 : 0);
        url += (url.indexOf('?') > -1 ? '&' : '?') + '_t=' + Date.now();

        var resp = await fetch(url, { method: 'GET', cache: 'no-store', signal: signal });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        var data = await resp.json();

        var list = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : []);
        return list.map(function (item) {
            if (!item) return null;
            if (typeof item === 'string') return { thumb: item, regular: item, full: item };
            if (item.urls) {
                var full = item.urls.original || item.urls.regular || item.urls.small;
                return {
                    thumb: item.urls.small || item.urls.regular || full,
                    regular: item.urls.regular || full,
                    full: full,
                    title: item.title || '',
                    author: item.author || ''
                };
            }
            if (item.url) return { thumb: item.url, regular: item.url, full: item.url };
            return null;
        }).filter(function (it) { return it && it.thumb; });
    }

    async function fetchImages(signal) {
        var pics = await (config.api === LOCAL_ID ? fetchLocal(signal) : fetchGeneric(config.api, signal));
        // 自定义接口的图片地址也会用作链接，仅允许 HTTP(S)。
        return pics.filter(function (pic) {
            return [pic.thumb, pic.regular, pic.full].every(function (src) {
                return !src || (typeof src === 'string' && /^https?:\/\//i.test(src));
            });
        });
    }

    /* ---------------- 下一批预取 ----------------
     * 当前批加载完成后，后台提前请求下一批数据并预载缩略图，
     * 滚动到底时直接命中浏览器缓存，实现"秒开"。
     * 预取以「API + 关键词 + 数量 + R18」为签名，配置变化后自动作废。 */
    var prefetched = null;

    function requestKey() {
        return [config.api, state.keyword, config.num, config.r18].join('|');
    }

    function prefetchNext() {
        var key = requestKey();
        if (prefetched && prefetched.key === key) return;
        discardPrefetch();
        var controller = new AbortController();
        prefetched = {
            key: key,
            controller: controller,
            promise: fetchImages(controller.signal).then(function (pics) {
                pics.forEach(function (p) {
                    var im = new Image();
                    im.src = thumbCandidates(p)[0];   // 与实际展示的首选地址保持一致
                });
                return pics;
            }).catch(function (err) {
                if (err && err.name !== 'AbortError') console.warn('预取失败：', err);
                return null;   // 预取失败不阻塞正式请求
            })
        };
    }

    /* 作废预取：中断请求并清空（配置变化 / 手动刷新时调用） */
    function discardPrefetch() {
        if (prefetched) {
            prefetched.controller.abort();
            prefetched = null;
        }
    }

    function takePrefetched() {
        var hit = null;
        if (prefetched) {
            if (prefetched.key === requestKey()) {
                hit = prefetched.promise;
            } else {
                prefetched.controller.abort();   // 签名过期的预取直接中断，省流量
            }
            prefetched = null;
        }
        return hit;
    }

    /* 中断进行中的请求与预取（用户主动搜索/刷新/改设置时调用）。
     * 旧批次的完成回调会因 seq 失效而自动忽略，不会污染新批次状态。 */
    function abortInFlight() {
        if (state.controller) {
            state.controller.abort();
            state.controller = null;
        }
        discardPrefetch();
        state.seq++;
        state.loading = false;
        loadingMore.classList.remove('show');
    }

    /* ---------------- 卡片渲染 ---------------- */
    function createCard() {
        var card = document.createElement('div');
        card.className = 'pick-box skeleton';
        var a = document.createElement('a');
        a.target = '_blank';
        a.rel = 'noopener';
        var img = document.createElement('img');
        img.loading = 'lazy';
        img.decoding = 'async';
        img.alt = 'setu';
        var overlay = document.createElement('div');
        overlay.className = 'pick-overlay';
        a.appendChild(img);
        card.appendChild(a);
        card.appendChild(overlay);
        gallery.appendChild(card);
        return { card: card, a: a, img: img, overlay: overlay };
    }

    /* 首选镜像加载失败时换备用镜像地址，非镜像地址返回 null */
    function alternateMirror(src) {
        if (src.indexOf('//' + PIXIV_IMG_PROXY + '/') > -1) {
            return src.replace(PIXIV_IMG_PROXY, PIXIV_IMG_PROXY_BAK);
        }
        return null;
    }

    /* 主镜像的缩放变体（/c/540x540_70 等路径）常需回源生成，偶尔要好几秒才能完成。
     * 不要在“慢但还没失败”时取消主镜像请求换备用镜像——取消后备用镜像可能
     * 不可达，最终反而被当成 404。只在主镜像真实 error 后切换；
     * 切到备用镜像后再等 THUMB_BACKUP_WAIT_MS，仍未完成才显示 404 占位图。 */
    var THUMB_BACKUP_WAIT_MS = 8000;

    /* 候选地址链：缩略图(主) → 缩略图(备)。
     * 预览只加载 small 小图，绝不回退到原图——慢网络下并发拉几 MB 的原图会打满带宽。
     * 大图只在点击后的灯箱里按需加载。 */
    function thumbCandidates(pic) {
        var list = [];
        function push(u) { if (u && list.indexOf(u) === -1) list.push(u); }
        push(pic.thumb);
        push(pic.thumb ? alternateMirror(pic.thumb) : null);
        return list;
    }

    function fillCard(ref, pic) {
        pendingImages++;
        return new Promise(function (resolve) {
            var candidates = thumbCandidates(pic);
            var idx = 0;
            var timer = null;
            var settled = false;

            function finish() {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                pendingImages--;
                resolve();
                maybeLoadMore();   // 腾出加载额度，尝试补下一批
            }

            function show404() {
                ref.card.classList.remove('skeleton');
                ref.img.classList.add('loaded');
                ref.img.src = 'img/404.svg';
                finish();
            }

            // 只在已经切到备用镜像后才计时；主镜像再慢也等它的 load / error，不主动取消。
            function armBackupTimer() {
                clearTimeout(timer);
                if (idx === 0) return;
                timer = setTimeout(function () {
                    if (!settled) show404();
                }, THUMB_BACKUP_WAIT_MS);
            }

            ref.img.addEventListener('load', function () {
                if (settled) return;
                ref.card.classList.remove('skeleton');
                ref.img.classList.add('loaded');
                finish();
            }, { once: true });

            ref.img.addEventListener('error', function onError() {
                if (settled) return;
                // 失败时沿候选链继续尝试，全部失败才 404
                if (idx < candidates.length - 1) {
                    idx++;
                    ref.img.addEventListener('error', onError, { once: true });
                    ref.img.src = candidates[idx];
                    armBackupTimer();
                    return;
                }
                show404();
            }, { once: true });

            ref.a.href = pic.full || pic.regular || pic.thumb;
            // 左键点击：灯箱内放大并加载常规大小；Ctrl/⌘/Shift + 点击或中键仍新标签打开原图
            ref.a.addEventListener('click', function (e) {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                openLightbox(pic);
            });
            ref.img.src = candidates[0];
            ref.img.alt = pic.title || 'setu';
            ref.overlay.innerHTML = pic.title
                ? '<strong>' + escapeHtml(pic.title) + '</strong>' +
                  (pic.author ? '<span>' + escapeHtml(pic.author) + '</span>' : '')
                : ICON_EXTERNAL + ' 点击放大查看';
        });
    }

    function escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    /* ---------------- 图片预览灯箱 ----------------
     * 列表始终只加载 small 小图；点击卡片弹出灯箱，
     * 先复用已缓存的小图（模糊占位），后台加载 regular 常规大小后替换，
     * 避免点开大图长时间白屏。加载失败自动沿镜像候选链降级。 */
    var lightboxSeq = 0;   // 序号：关闭灯箱或换图后，使旧的加载回调失效

    /* 大图候选链：常规大小(主) → 常规大小(备) → 原图(主) → 原图(备)，已在展示的小图除外 */
    function fullCandidates(pic) {
        var list = [];
        function push(u) { if (u && u !== pic.thumb && list.indexOf(u) === -1) list.push(u); }
        push(pic.regular);
        push(pic.regular ? alternateMirror(pic.regular) : null);
        push(pic.full);
        push(pic.full ? alternateMirror(pic.full) : null);
        return list;
    }

    function openLightbox(pic) {
        var seq = ++lightboxSeq;

        // 先显示已缓存的小图，避免打开瞬间空白
        lightboxImg.src = pic.thumb;
        lightboxImg.alt = pic.title || 'setu';
        lightboxTitle.textContent = pic.title || '';
        lightboxAuthor.textContent = pic.author || '';
        lightboxOrigin.href = pic.full || pic.regular || pic.thumb;
        lightbox.classList.add('open');
        document.body.style.overflow = 'hidden';

        var candidates = fullCandidates(pic);
        if (!candidates.length) {   // 只有小图可用，直接清晰展示
            lightbox.classList.remove('loading');
            lightboxImg.classList.remove('low-res');
            return;
        }
        lightbox.classList.add('loading');
        lightboxImg.classList.add('low-res');

        var idx = 0;
        var loader = new Image();
        loader.onload = function () {
            if (seq !== lightboxSeq) return;   // 灯箱已关闭或已换图
            lightbox.classList.remove('loading');
            lightboxImg.src = candidates[idx];
            lightboxImg.classList.remove('low-res');
        };
        loader.onerror = function () {
            if (seq !== lightboxSeq) return;
            if (idx < candidates.length - 1) {
                idx++;
                loader.src = candidates[idx];   // 换下一个候选地址
            } else {
                // 大图全部失败：保留小图清晰显示，不阻塞浏览
                lightbox.classList.remove('loading');
                lightboxImg.classList.remove('low-res');
            }
        };
        loader.src = candidates[0];
    }

    function closeLightbox() {
        if (!lightbox.classList.contains('open')) return;
        lightboxSeq++;   // 使进行中的大图加载回调失效
        lightbox.classList.remove('open', 'loading');
        document.body.style.overflow = '';
    }

    lightboxClose.addEventListener('click', closeLightbox);
    lightbox.addEventListener('click', function (e) {
        // 点击图片与底部信息栏以外的空白区域关闭
        if (e.target === lightbox || e.target.classList.contains('lightbox-stage')) closeLightbox();
    });

    /* ---------------- 加载一批图片 ---------------- */
    async function loadBatch() {
        if (state.loading || (config.api === LOCAL_ID && remaining && !remaining.length)) return;
        state.loading = true;
        var seq = state.seq;
        var controller = new AbortController();
        state.controller = controller;
        loadingMore.classList.add('show');

        // 先占位骨架屏（首屏图片标记高优先级，优先于其他资源加载）
        var firstScreen = !gallery.children.length;
        var refs = [];
        for (var i = 0; i < config.num; i++) {
            var ref = createCard();
            if (firstScreen) ref.img.fetchPriority = 'high';
            refs.push(ref);
        }

        var filled = false;   // 本批是否成功填充了图片
        try {
            // 优先吃掉后台预取好的下一批；未预取 / 预取失败则现场请求
            var pre = takePrefetched();
            var pics = pre ? await pre : null;
            if (!pics) pics = await fetchImages(controller.signal);
            if (!pics.length) {
                refs.forEach(function (r) { r.card.remove(); });
                if (!gallery.children.length) {
                    showEmpty(state.keyword
                        ? '搜不到叫「' + state.keyword + '」的图片啊 QAQ'
                        : (config.api === LOCAL_ID && config.r18
                            ? '站内 R18 图库暂时没有内容，等待每日更新后再来看看吧'
                            : 'API 没有返回图片，换个接口试试？'));
                } else {
                    toast('没有更多图片了', 'error');
                }
                return;
            }
            hideEmpty();
            // 只等 API 返回就填充卡片，图片在后台下载，不再整批等齐
            refs.forEach(function (ref, idx) {
                if (pics[idx]) fillCard(ref, pics[idx]);
                else ref.card.remove();
            });
            filled = true;
        } catch (err) {
            refs.forEach(function (r) { r.card.remove(); });
            if (err && err.name === 'AbortError') return;   // 被新请求中断，静默退出
            console.warn(err);
            if (!gallery.children.length) {
                showEmpty('API 请求失败，请检查网络或更换 API 接口');
            }
            toast('请求失败：' + err.message, 'error');
        } finally {
            // 过期批次不得触碰全局状态（新批次已接管）
            if (seq === state.seq) {
                state.loading = false;
                state.controller = null;
                loadingMore.classList.remove('show');
                if (filled) {
                    if (config.api !== LOCAL_ID) prefetchNext();     // 后台预取下一批，滚动到底时直接命中缓存
                    maybeLoadMore();    // 内容还不够一屏（手机端首屏常见）时自动补下一批
                }
            }
        }
    }

    function showEmpty(msg) {
        nullerrText.textContent = msg;
        nullerr.style.display = 'block';
    }

    function hideEmpty() {
        nullerr.style.display = 'none';
    }

    function resetGallery() {
        remaining = null;
        document.getElementById('notice-text').textContent = '滚动到底部自动加载更多 · 点击右上角齿轮可自定义 API';
        gallery.innerHTML = '';
        hideEmpty();
    }

    /* ---------------- 滚动加载 & 回到顶部 ---------------- */

    /* 距底部不足 800px 就加载下一批；页面不够一屏时也靠它自动补满。
     * 未加载完成的图片超过 20 张时暂停，消化后继续 */
    function maybeLoadMore() {
        if (pendingImages > MAX_PENDING_IMAGES) return;
        var scrollTop = window.scrollY || window.pageYOffset || 0;
        var clientHeight = document.documentElement.clientHeight;
        var scrollHeight = document.documentElement.scrollHeight;
        if (scrollHeight - scrollTop - clientHeight < 800) {
            loadBatch();
        }
    }

    var scrollTicking = false;
    window.addEventListener('scroll', function () {
        if (scrollTicking) return;
        scrollTicking = true;
        requestAnimationFrame(function () {
            scrollTicking = false;
            maybeLoadMore();
        });
    }, { passive: true });

    // 手机旋转屏幕 / 窗口尺寸变化后，若内容不足一屏则自动补一批
    var resizeTimer = null;
    window.addEventListener('resize', function () {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(maybeLoadMore, 200);
    });


    /* ---------------- 搜索 ---------------- */
    searchForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var val = new FormData(searchForm).get('value');
        state.keyword = (val || '').trim();
        abortInFlight();   // 中断进行中的请求，立即以新关键词加载
        resetGallery();
        loadBatch();
    });

    /* ---------------- 刷新 ---------------- */
    refreshBtn.addEventListener('click', function () {
        abortInFlight();   // 中断进行中的请求，立即刷新
        addOnRefresh = config.api === LOCAL_ID;
        refreshBtn.classList.add('spinning');
        resetGallery();
        loadBatch().finally(function () {
            setTimeout(function () { refreshBtn.classList.remove('spinning'); }, 500);
        });
    });

    /* ---------------- 设置弹窗 ---------------- */
    function isCustomApi() {
        return config.api !== LOCAL_ID &&
               !PRESETS.some(function (p) { return p.id === config.api; });
    }

    function activePresetId() {
        if (config.api === LOCAL_ID) return LOCAL_ID;
        if (isCustomApi()) return 'custom';
        return config.api;
    }

    function openModal() {
        customApiInput.value = isCustomApi() ? config.api : '';
        customNumInput.value = config.num;
        r18Toggle.checked = !!config.r18;
        renderPresets();
        settingsModal.classList.add('open');
    }

    function closeModal() {
        settingsModal.classList.remove('open');
    }

    function renderPresets() {
        presetList.innerHTML = '';
        var activeId = activePresetId();
        PRESETS.forEach(function (p) {
            var item = document.createElement('div');
            item.className = 'preset-item' + (activeId === p.id ? ' active' : '');

            var textWrap = document.createElement('div');
            var nameEl = document.createElement('div');
            nameEl.className = 'preset-name';
            nameEl.textContent = p.name;
            var descEl = document.createElement('div');
            descEl.className = 'preset-url';
            descEl.textContent = p.desc;
            textWrap.appendChild(nameEl);
            textWrap.appendChild(descEl);

            item.appendChild(textWrap);
            item.insertAdjacentHTML('beforeend', ICON_CHECK);

            item.addEventListener('click', function () {
                if (p.id === 'custom') {
                    customApiInput.focus();
                } else {
                    config.api = p.id;
                    customApiInput.value = '';
                }
                renderPresets();
            });
            presetList.appendChild(item);
        });
    }

    customApiInput.addEventListener('input', renderPresets);
    settingsBtn.addEventListener('click', openModal);

    settingsModal.addEventListener('click', function (e) {
        if (e.target === settingsModal) closeModal();
    });

    document.querySelectorAll('[data-close]').forEach(function (btn) {
        btn.addEventListener('click', function () {
            document.getElementById(btn.getAttribute('data-close')).classList.remove('open');
        });
    });

    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            if (lightbox.classList.contains('open')) closeLightbox();
            else closeModal();
        }
    });

    saveApiBtn.addEventListener('click', function () {
        var customUrl = customApiInput.value.trim();
        var num = parseInt(customNumInput.value, 10);

        if (customUrl) {
            if (!/^https?:\/\//i.test(customUrl)) {
                toast('API 地址必须以 http:// 或 https:// 开头', 'error');
                return;
            }
            config.api = customUrl;
        } else if (activePresetId() === 'custom') {
            toast('请填写自定义 API 地址，或选择预设接口', 'error');
            return;
        }

        if (!isNaN(num)) {
            config.num = Math.min(20, Math.max(1, num));
        }

        if (r18Toggle.checked && !config.r18 &&
            !window.confirm('开启 R18 模式后可能显示成人内容，仅限已满 18 周岁的成年人。确认继续吗？')) {
            return;
        }
        config.r18 = r18Toggle.checked;

        saveConfig(config);
        closeModal();
        toast(config.r18 ? '设置已保存，R18 模式已开启' : '设置已保存，正在刷新...', 'success');
        abortInFlight();   // 中断旧配置的进行中请求（如卡住/报错的），立即用新设置刷新
        resetGallery();
        loadBatch();
    });

    resetApiBtn.addEventListener('click', function () {
        config = Object.assign({}, DEFAULT_CONFIG);
        saveConfig(config);
        customApiInput.value = '';
        renderPresets();
        customNumInput.value = config.num;
        r18Toggle.checked = config.r18;
        toast('已恢复默认 API，正在刷新...', 'success');
        abortInFlight();
        resetGallery();
        loadBatch();
    });

    /* ---------------- 初始化 ---------------- */
    loadBatch();
})();
