// 小红书签名页的登录守卫。移植自搬小书 iOS GlobalWebViewManager.xhsLoginGuardScript（原样）。
// 签名页不带账号 cookie，站点会弹登录框并轮询二维码接口（login/qrcode/create|status）：
// 这里拦下这两个请求（fetch / XHR 都拦，返回 status=disabled 的假响应，不出网），并关掉登录弹窗。
// 薯薯补充：window.__XHS_QR_BLOCKED__ 计数被拦次数，供 MCP xhs_debug 验证。
(() => {
    if (window.__XHS_LOGIN_GUARD_INSTALLED__) return;
    window.__XHS_LOGIN_GUARD_INSTALLED__ = true;

    var host = location && location.hostname ? location.hostname : '';
    if (host !== 'xiaohongshu.com' && !host.endsWith('.xiaohongshu.com') && host !== 'rednote.com' && !host.endsWith('.rednote.com')) {
        return;
    }

    var storeClosed = false;
    var qrRequestPattern = /\/api\/sns\/web\/v1\/login\/qrcode\/(create|status)(?:[/?#]|$)/i;

    function resolveUrl(input) {
        try {
            if (!input) return '';
            if (typeof input === 'string') {
                return new URL(input, location.href).href;
            }
            if (typeof Request !== 'undefined' && input instanceof Request) {
                return input.url || '';
            }
            if (input.url) {
                return new URL(input.url, location.href).href;
            }
            return String(input);
        } catch (e) {
            try {
                return String(input && input.url ? input.url : input);
            } catch (_) {
                return '';
            }
        }
    }

    function isQrLoginRequest(input) {
        var url = resolveUrl(input);
        var hit = !!url && qrRequestPattern.test(url);
        if (hit) window.__XHS_QR_BLOCKED__ = (window.__XHS_QR_BLOCKED__ || 0) + 1;
        return hit;
    }

    function buildBlockedQrResponse(url) {
        var isCreate = /\/create(?:[/?#]|$)/i.test(url);
        return JSON.stringify({
            success: true,
            code: 0,
            msg: 'login modal disabled',
            data: isCreate ? {
                qr_id: '',
                qr_code: '',
                qr_code_url: '',
                expire_time: 0,
                status: 'disabled'
            } : {
                qr_id: '',
                status: 'disabled',
                scanned: false,
                expire_time: 0
            }
        });
    }

    function dispatchXhrEvent(xhr, type) {
        try {
            var event = new Event(type);
            var handler = xhr['on' + type];
            if (typeof handler === 'function') {
                handler.call(xhr, event);
            }
            xhr.dispatchEvent(event);
        } catch (e) {}
    }

    function installQrRequestGuards() {
        if (window.__XHS_LOGIN_GUARD_NETWORK_INSTALLED__) return;
        window.__XHS_LOGIN_GUARD_NETWORK_INSTALLED__ = true;

        var originalFetch = window.fetch;
        if (typeof originalFetch === 'function') {
            window.fetch = function(input, init) {
                var url = resolveUrl(input);
                if (isQrLoginRequest(url)) {
                    fix();
                    return Promise.resolve(
                        new Response(buildBlockedQrResponse(url), {
                            status: 200,
                            headers: { 'Content-Type': 'application/json' }
                        })
                    );
                }
                return originalFetch.apply(this, arguments);
            };
        }

        if (typeof XMLHttpRequest === 'undefined') return;

        var originalOpen = XMLHttpRequest.prototype.open;
        var originalSend = XMLHttpRequest.prototype.send;
        var originalSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

        XMLHttpRequest.prototype.open = function(method, url) {
            var resolvedUrl = resolveUrl(url);
            this.__xhsBlockedQrLoginUrl = isQrLoginRequest(resolvedUrl) ? resolvedUrl : '';
            if (this.__xhsBlockedQrLoginUrl) {
                this.__xhsBlockedQrLoginResponse = buildBlockedQrResponse(this.__xhsBlockedQrLoginUrl);
                return;
            }
            return originalOpen.apply(this, arguments);
        };

        XMLHttpRequest.prototype.setRequestHeader = function(header, value) {
            if (this.__xhsBlockedQrLoginUrl) return;
            return originalSetRequestHeader.apply(this, arguments);
        };

        XMLHttpRequest.prototype.send = function(body) {
            if (!this.__xhsBlockedQrLoginUrl) {
                return originalSend.apply(this, arguments);
            }

            fix();

            var xhr = this;
            var payload = xhr.__xhsBlockedQrLoginResponse || '{}';
            var headers = 'content-type: application/json\\r\\n';

            try {
                Object.defineProperty(xhr, 'readyState', {
                    configurable: true,
                    get: function() { return 4; }
                });
                Object.defineProperty(xhr, 'status', {
                    configurable: true,
                    get: function() { return 200; }
                });
                Object.defineProperty(xhr, 'statusText', {
                    configurable: true,
                    get: function() { return 'OK'; }
                });
                Object.defineProperty(xhr, 'responseURL', {
                    configurable: true,
                    get: function() { return xhr.__xhsBlockedQrLoginUrl || ''; }
                });
                Object.defineProperty(xhr, 'responseText', {
                    configurable: true,
                    get: function() { return payload; }
                });
                Object.defineProperty(xhr, 'response', {
                    configurable: true,
                    get: function() {
                        return xhr.responseType === 'json' ? JSON.parse(payload) : payload;
                    }
                });
            } catch (e) {}

            xhr.getAllResponseHeaders = function() {
                return headers;
            };
            xhr.getResponseHeader = function(name) {
                return name && name.toLowerCase() == 'content-type'
                    ? 'application/json'
                    : null;
            };

            setTimeout(function() {
                dispatchXhrEvent(xhr, 'readystatechange');
                dispatchXhrEvent(xhr, 'load');
                dispatchXhrEvent(xhr, 'loadend');
            }, 0);
        };
    }

    function fix() {
        var modals = document.querySelectorAll('.reds-modal-open.login-modal');
        for (var i = 0; i < modals.length; i++) {
            modals[i].classList.remove('reds-modal-open');
            modals[i].style.display = 'none';
        }

        var html = document.documentElement;
        if (html && html.classList.contains('reds-lock-scroll')) {
            html.classList.remove('reds-lock-scroll');
        }
        if (document.body) {
            document.body.style.setProperty('overflow', 'auto', 'important');
        }
        if (html) {
            html.style.setProperty('overflow', 'auto', 'important');
        }

        if (storeClosed) return;
        try {
            var appRoot = document.querySelector('#app');
            var vueApp = appRoot && appRoot.__vue_app__;
            var pinia = vueApp &&
                vueApp.config &&
                vueApp.config.globalProperties &&
                vueApp.config.globalProperties.$pinia;
            var store = pinia && pinia._s && pinia._s.get && pinia._s.get('login');
            if (store && store.showLogin && typeof store.closeLogin === 'function') {
                store.closeLogin();
                storeClosed = true;
            }
        } catch (e) {}
    }

    installQrRequestGuards();
    fix();

    var observer = new MutationObserver(function(mutations) {
        for (var i = 0; i < mutations.length; i++) {
            var mutation = mutations[i];
            if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                var target = mutation.target;
                if (
                    target &&
                    target.classList &&
                    target.classList.contains('reds-modal-open') &&
                    target.classList.contains('login-modal')
                ) {
                    fix();
                    return;
                }
            }

            if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
                fix();
                return;
            }
        }
    });

    function startObserve() {
        if (!document.documentElement) return;
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class']
        });
    }

    if (document.documentElement) {
        startObserve();
    } else {
        document.addEventListener('DOMContentLoaded', startObserve, { once: true });
    }

    var polls = 0;
    var interval = setInterval(function() {
        fix();
        if (++polls > 50) {
            clearInterval(interval);
        }
    }, 100);
})();
