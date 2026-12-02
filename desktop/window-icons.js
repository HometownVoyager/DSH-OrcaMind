'use strict';

// 标题栏 / 任务栏「双色鲸鱼」——Windows 原生窗口图标的槽位分流。
//
// 背景（2026-12-03 实测，Windows 10 19045 + WinForms 探针）：
//   WM_SETICON ICON_SMALL  (0) -> 标题栏左上角那颗小图标
//   WM_SETICON ICON_SMALL2 (2) -> 任务栏按钮；**优先于** ICON_SMALL
//   WM_SETICON ICON_BIG    (1) -> Alt+Tab / 任务视图；仅在 SMALL 与 SMALL2
//                                 都为 0 时被任务栏拿去兜底
// 也就是说 Electron 的 `win.setIcon()` 只能让两处显示同一张图（它同时写
// SMALL 与 BIG），要做到「标题栏一色、任务栏另一色」必须绕到底层自己发
// WM_SETICON。这里用 koffi（纯 FFI，无需编译）调 user32 完成，缺失 koffi
// 时自动退化回 `win.setIcon()`（两处同色，不影响可用性）。
//
// 配色规则（用户指定，严格照办）：
//   DSH 主题深色 -> 标题栏 = 浅色鲸鱼，任务栏 = 深色鲸鱼
//   DSH 主题浅色 -> 标题栏 = 深色鲸鱼，任务栏 = 浅色鲸鱼
// 即：标题栏取「与主题相反」的一版，任务栏取「与主题相同」的一版。
//
// 两版图标由 scripts/make-icons.js 从同一张正版鲸鱼（build/icon.png）派生：
// 浅色版只是把 RGB 换成白色、alpha 原样，几何完全一致，绝不重绘。

const fs = require('fs');
const path = require('path');

/** 主题 -> 该主题下「标题栏」该用的变体（与主题相反）。 */
const CAPTION_VARIANT = { dark: 'light', light: 'dark' };
/** 主题 -> 该主题下「任务栏」该用的变体（与主题一致）。 */
const TASKBAR_VARIANT = { dark: 'dark', light: 'light' };

const ICO = { dark: 'icon-dark.ico', light: 'icon-light.ico' };
const PNG = { dark: 'icon.png', light: 'icon-light.png' };

const IMAGE_ICON = 1;
const LR_LOADFROMFILE = 0x0010;
const WM_SETICON = 0x0080;
const WM_GETICON = 0x007F;
const ICON_SMALL = 0;
const ICON_BIG = 1;
const ICON_SMALL2 = 2;
const SM_CXICON = 11;
const SM_CXSMICON = 49;

// ---------- FFI 绑定（懒加载；失败只降级，不抛给上层） ----------

let api = null;
let ffiError = null;

function bind() {
  if (api !== null || ffiError !== null) return api;
  try {
    // 打包后 koffi 经 asarUnpack 落在 app.asar.unpacked，require 会自动处理。
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    api = {
      LoadImageW: user32.func(
        'intptr_t __stdcall LoadImageW(intptr_t hInst, str16 name, uint32_t type,' +
        ' int32_t cx, int32_t cy, uint32_t fuLoad)'
      ),
      SendMessageW: user32.func(
        'intptr_t __stdcall SendMessageW(intptr_t hWnd, uint32_t msg, intptr_t wParam, intptr_t lParam)'
      ),
      GetSystemMetrics: user32.func('int __stdcall GetSystemMetrics(int32_t nIndex)'),
      // 这两个都是「按 DPI 取尺寸」，避免 GetSystemMetrics 受进程 DPI 感知状态影响。
      // Win10 1607+；取不到时回退到 GetSystemMetrics（见 iconSizes）。
      GetSystemMetricsForDpi: (() => {
        try {
          return user32.func('int __stdcall GetSystemMetricsForDpi(int32_t nIndex, uint32_t dpi)');
        } catch (_) {
          return null;
        }
      })(),
      GetDpiForWindow: (() => {
        try {
          return user32.func('uint32_t __stdcall GetDpiForWindow(intptr_t hWnd)');
        } catch (_) {
          return null;
        }
      })(),
    };
  } catch (err) {
    ffiError = err && err.message ? err.message : String(err);
    api = null;
  }
  return api;
}

/** 图标目录：打包后在 resources/build，开发模式在 desktop/build。 */
function iconDir(app) {
  return app && app.isPackaged
    ? path.join(process.resourcesPath, 'build')
    : path.join(__dirname, 'build');
}

/** 该窗口所在显示器的 DPI（96 = 100%）。 */
function dpiOf(hwnd) {
  const a = bind();
  if (!a) return 96;
  try {
    if (a.GetDpiForWindow) {
      const dpi = Number(a.GetDpiForWindow(hwnd));
      if (dpi > 0) return dpi;
    }
  } catch (_) { /* 回退 */ }
  try {
    // GetDpiForSystem = 68
    const dpi = Number(a.GetSystemMetrics(68));
    if (dpi > 0) return dpi;
  } catch (_) { /* 回退 */ }
  return 96;
}

/**
 * 标题栏与任务栏该用的图标边长（物理像素）。
 *
 * 坑：GetSystemMetrics(SM_CXSMICON/SM_CXICON) 在 **DPI-aware 进程里已经返回
 * 缩放后**的值（144 DPI 下 16→24、32→48），再乘一次 scale 就变成双重缩放，
 * HICON 比系统要画的大，Windows 只能缩小采样，图标发虚。实测 record：
 * 150% 缩放下曾算出 36/72，正确值是 24/48。
 *
 * 因此优先用 GetSystemMetricsForDpi（按给定 DPI 取值，语义明确、不受进程
 * DPI 感知状态影响）；老系统没有该 API 时退回 GetSystemMetrics，并且**不再
 * 额外乘 scale**——它返回的同样是当前进程 DPI 下的尺寸。
 */
function iconSizes(hwnd) {
  const a = bind();
  const dpi = dpiOf(hwnd);
  const fallbackSmall = 16;
  const fallbackBig = 32;
  if (!a) return { small: fallbackSmall, big: fallbackBig, dpi, source: 'default' };

  if (a.GetSystemMetricsForDpi) {
    try {
      const small = Number(a.GetSystemMetricsForDpi(SM_CXSMICON, dpi));
      const big = Number(a.GetSystemMetricsForDpi(SM_CXICON, dpi));
      if (small > 0 && big > 0) return { small, big, dpi, source: 'GetSystemMetricsForDpi' };
    } catch (_) { /* 落到回退 */ }
  }
  try {
    const small = Number(a.GetSystemMetrics(SM_CXSMICON));
    const big = Number(a.GetSystemMetrics(SM_CXICON));
    if (small > 0 && big > 0) return { small, big, dpi, source: 'GetSystemMetrics' };
  } catch (_) { /* 落到默认值 */ }
  return { small: fallbackSmall, big: fallbackBig, dpi, source: 'default' };
}

/** HICON 句柄缓存：同一文件同一尺寸只 LoadImage 一次，且永不 Destroy。 */
const hiconCache = new Map();

function loadHicon(dir, variant, size) {
  const a = bind();
  if (!a) return 0;
  const file = path.join(dir, ICO[variant]);
  const key = `${file}@${size}`;
  const hit = hiconCache.get(key);
  if (hit !== undefined) return hit;
  let handle = 0;
  try {
    handle = Number(a.LoadImageW(0, file, IMAGE_ICON, size, size, LR_LOADFROMFILE));
  } catch (_) {
    handle = 0;
  }
  if (!handle) return 0;
  // 句柄随进程存活：窗口可能在任意时刻被系统重新取图，销毁会导致图标变空。
  hiconCache.set(key, handle);
  return handle;
}

/** 从 Electron BrowserWindow 取 Win32 HWND（64 位下是 8 字节）。 */
function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  if (!buf || buf.length === 0) return 0;
  return buf.length >= 8 ? Number(buf.readBigInt64LE(0)) : Number(buf.readInt32LE(0));
}

/**
 * 给窗口换上「标题栏一色、任务栏另一色」的双色鲸鱼。
 * 重复调用是安全的；主题切换时重调即可。
 * @param win Electron BrowserWindow
 * @param theme 'dark' | 'light'（DSH 本体当前主题）
 * @param app Electron app（用于判定打包目录）
 * @returns {{ ok: boolean, mode: 'split'|'single', detail: string }}
 */
function applyWindowIcons(win, theme, app) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
    return { ok: false, mode: 'single', detail: 'window destroyed' };
  }
  const dark = theme !== 'light';
  const captionVariant = CAPTION_VARIANT[dark ? 'dark' : 'light'];
  const taskbarVariant = TASKBAR_VARIANT[dark ? 'dark' : 'light'];
  const dir = iconDir(app);

  const a = bind();
  if (!a) {
    // 没有 FFI：两处只能同色。优先保证标题栏（一眼可见的那处）正确。
    try {
      win.setIcon(path.join(dir, PNG[captionVariant]));
      return { ok: true, mode: 'single', detail: `koffi 不可用（${ffiError}），两处同色` };
    } catch (err) {
      return { ok: false, mode: 'single', detail: `setIcon 失败：${err && err.message}` };
    }
  }

  let hwnd = 0;
  try {
    hwnd = hwndOf(win);
  } catch (err) {
    return { ok: false, mode: 'single', detail: `取 HWND 失败：${err && err.message}` };
  }
  if (!hwnd) return { ok: false, mode: 'single', detail: 'HWND 为空' };

  // 注意：这里拿到的是**物理像素**尺寸，不要再乘 DPI 缩放（见 iconSizes 的注释）。
  const sizes = iconSizes(hwnd);
  const smallPx = Math.max(16, sizes.small);
  const bigPx = Math.max(16, sizes.big);

  const captionIcon = loadHicon(dir, captionVariant, smallPx);
  const taskbarIcon = loadHicon(dir, taskbarVariant, bigPx);
  if (!captionIcon || !taskbarIcon) {
    try {
      win.setIcon(path.join(dir, PNG[captionVariant]));
    } catch (_) { /* 忽略 */ }
    return { ok: false, mode: 'single', detail: `LoadImage 失败（${ICO[captionVariant]} / ${ICO[taskbarVariant]}）` };
  }

  try {
    // 顺序无关，但按「大槽位先、小槽位后」写更贴近系统取图顺序，便于排查。
    a.SendMessageW(hwnd, WM_SETICON, ICON_BIG, taskbarIcon);
    a.SendMessageW(hwnd, WM_SETICON, ICON_SMALL2, taskbarIcon);
    a.SendMessageW(hwnd, WM_SETICON, ICON_SMALL, captionIcon);
  } catch (err) {
    return { ok: false, mode: 'single', detail: `WM_SETICON 失败：${err && err.message}` };
  }

  // 回读确认三个槽位确实落地（失败时留在日志里，不必再猜）。
  let readback = '';
  try {
    const rb = [ICON_SMALL, ICON_BIG, ICON_SMALL2].map((slot) =>
      Number(a.SendMessageW(hwnd, WM_GETICON, slot, 0))
    );
    readback = `small=${rb[0] !== 0} big=${rb[1] !== 0} small2=${rb[2] !== 0}`;
  } catch (_) { /* 回读失败不影响已生效的设置 */ }

  return {
    ok: true,
    mode: 'split',
    detail: [
      `标题栏=${captionVariant}(${smallPx}px)`,
      `任务栏=${taskbarVariant}(${bigPx}px)`,
      `dpi=${sizes.dpi}(${sizes.source})`,
      readback,
    ].filter(Boolean).join(' '),
  };
}

/** 供诊断：当前双色能力是否可用。 */
function describe() {
  const a = bind();
  return a ? 'koffi 就绪' : `koffi 不可用：${ffiError || '未知'}`;
}

module.exports = { applyWindowIcons, describe, CAPTION_VARIANT, TASKBAR_VARIANT };
