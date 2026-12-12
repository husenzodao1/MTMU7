/**
 * The phone app's first moment, inline in every page so it runs as the HTML
 * is parsed, long before the page's own JavaScript: the phone's splash is
 * taken away at once — the page is there, nothing is played over it — and an
 * app on a web view older than the portal is built for is told how to update
 * it, in plain script any web view runs. What happened is left on window for
 * the app's diagnostics. Outside the app it does nothing.
 */

/** The oldest web view the portal is built for (Chrome 111: the colours and layout the styles use). */
const OLD_WEBVIEW = 111;

export const APP_START_SCRIPT = `(function(){
var ua=navigator.userAgent,cap=window.Capacitor,app=ua.indexOf('MTMU7App')>=0;
if(!app)return;
var how='no-bridge';
try{if(cap&&typeof cap.nativePromise==='function'){how='hidden';cap.nativePromise('SplashScreen','hide',{fadeOutDuration:120}).catch(function(){});}}catch(e){how='error';}
window.__appLaunch={at:Math.round(performance.now()),splash:how,skipped:true};
try{var v=/Chrome\\/(\\d+)/.exec(ua);if(v&&+v[1]<OLD_WEBVIEW){
var lang=(document.documentElement.lang||'tg').slice(0,2);
var say={tg:['Барои кори дурусти барнома «Android System WebView»-ро дар Play Маркет навсозӣ кунед.','Навсозӣ'],ru:['Для правильной работы приложения обновите «Android System WebView» в Play Маркете.','Обновить'],en:['For the app to work properly, update “Android System WebView” in the Play Store.','Update']}[lang]||null;
if(say){var b=document.createElement('div');b.setAttribute('role','alert');
b.style.cssText='position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom) + 16px);z-index:200;background:#fff;color:#111;border-radius:12px;padding:12px 14px;box-shadow:0 8px 30px rgba(0,0,0,.25);font:14px/1.4 sans-serif;display:flex;gap:10px;align-items:center';
var p=document.createElement('span');p.style.flex='1';p.textContent=say[0];var a=document.createElement('a');a.href='market://details?id=com.google.android.webview';a.textContent=say[1];
a.style.cssText='background:#1f2937;color:#fff;border-radius:8px;padding:6px 12px;font-weight:600;text-decoration:none;white-space:nowrap';
b.appendChild(p);b.appendChild(a);document.body.appendChild(b);}}}catch(e){}
})();`.replace("OLD_WEBVIEW", String(OLD_WEBVIEW));
