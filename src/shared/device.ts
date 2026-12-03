/**
 * Lightweight, non-intrusive device, browser, display and media telemetry.
 *
 * Runs with zero permission prompts. Media device labels are only exposed by
 * the browser after camera/mic permission has been granted in that origin, so
 * `inspectMediaDevices()` is best called inside the enclave once `getUserMedia`
 * succeeds.
 */

import type {
  DeviceInfo,
  DeviceNetworkInfo,
  DeviceScreenInfo,
  MediaDeviceSummaryItem,
  MediaDevicesSummary,
} from './protocol';

interface UADataBrand {
  brand: string;
  version: string;
}

interface UADataHighEntropyValues {
  platform?: string;
  platformVersion?: string;
  architecture?: string;
  model?: string;
  mobile?: boolean;
  fullVersionList?: UADataBrand[];
}

interface NavigatorUAData {
  brands?: UADataBrand[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<UADataHighEntropyValues>;
}

interface NavigatorWithExtras extends Navigator {
  userAgentData?: NavigatorUAData;
  deviceMemory?: number;
  connection?: {
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    saveData?: boolean;
  };
}

interface ScreenWithExtended extends Screen {
  isExtended?: boolean;
}

const VIRTUAL_CAM_PATTERN =
  /\b(obs|virtual|manycam|snap\s*camera|xsplit|camtwist|droidcam|iriun|epoccam|splitcam|youcam|mmhmm|ndi)\b/i;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function pickBrand(brands?: UADataBrand[]): { browser: string; browserVersion?: string } | null {
  if (!brands?.length) return null;
  const real = brands.filter((b) => !/not.?a.?brand/i.test(b.brand));
  const preferred =
    real.find((b) => /edge|chrome|opera|brave|vivaldi/i.test(b.brand)) ??
    real.find((b) => !/chromium/i.test(b.brand)) ??
    real[0];
  if (!preferred) return null;
  return { browser: preferred.brand, browserVersion: preferred.version || undefined };
}

function parseUserAgentFallback(ua: string): {
  os: string;
  osVersion?: string;
  browser: string;
  browserVersion?: string;
  isMobile: boolean;
} {
  const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);

  let os = 'Unknown';
  let osVersion: string | undefined;
  if (/Windows NT ([\d.]+)/i.test(ua)) {
    os = 'Windows';
    osVersion = RegExp.$1;
  } else if (/CrOS\s+\S+\s+([\d.]+)/i.test(ua)) {
    os = 'Chrome OS';
    osVersion = RegExp.$1;
  } else if (/Android\s+([\d.]+)/i.test(ua)) {
    os = 'Android';
    osVersion = RegExp.$1;
  } else if (/iPhone OS ([\d_]+)|CPU OS ([\d_]+)/i.test(ua)) {
    os = 'iOS';
    osVersion = (RegExp.$1 || RegExp.$2).replace(/_/g, '.');
  } else if (/Mac OS X ([\d_]+)/i.test(ua)) {
    os = 'macOS';
    osVersion = RegExp.$1.replace(/_/g, '.');
  } else if (/Linux/i.test(ua)) {
    os = 'Linux';
  }

  let browser = 'Unknown';
  let browserVersion: string | undefined;
  if (/Edg(?:e|A|iOS)?\/([\d.]+)/i.test(ua)) {
    browser = 'Microsoft Edge';
    browserVersion = RegExp.$1;
  } else if (/OPR\/([\d.]+)/i.test(ua)) {
    browser = 'Opera';
    browserVersion = RegExp.$1;
  } else if (/Chrome\/([\d.]+)/i.test(ua)) {
    browser = 'Google Chrome';
    browserVersion = RegExp.$1;
  } else if (/Firefox\/([\d.]+)/i.test(ua)) {
    browser = 'Firefox';
    browserVersion = RegExp.$1;
  } else if (/Version\/([\d.]+).*Safari/i.test(ua)) {
    browser = 'Safari';
    browserVersion = RegExp.$1;
  }

  return { os, osVersion, browser, browserVersion, isMobile };
}

function readScreenInfo(): DeviceScreenInfo {
  const s = typeof screen !== 'undefined' ? (screen as ScreenWithExtended) : undefined;
  return {
    width: s?.width ?? 0,
    height: s?.height ?? 0,
    availWidth: s?.availWidth ?? 0,
    availHeight: s?.availHeight ?? 0,
    dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    ...(typeof s?.isExtended === 'boolean' ? { isExtended: s.isExtended } : {}),
  };
}

function readNetworkInfo(nav: NavigatorWithExtras): DeviceNetworkInfo | undefined {
  const conn = nav.connection;
  if (!conn) return undefined;
  const info: DeviceNetworkInfo = {
    ...(conn.effectiveType ? { effectiveType: conn.effectiveType } : {}),
    ...(typeof conn.downlink === 'number' ? { downlink: conn.downlink } : {}),
    ...(typeof conn.rtt === 'number' ? { rtt: conn.rtt } : {}),
    ...(typeof conn.saveData === 'boolean' ? { saveData: conn.saveData } : {}),
  };
  return Object.keys(info).length ? info : undefined;
}

/**
 * Collects device, browser, display and network information in the current
 * browser context without triggering any permission prompts.
 */
export async function collectDeviceInfo(): Promise<DeviceInfo> {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as NavigatorWithExtras;
  const ua = nav.userAgent || '';
  const fallback = parseUserAgentFallback(ua);

  let os = fallback.os;
  let osVersion = fallback.osVersion;
  let architecture: string | undefined;
  let deviceModel: string | undefined;
  let browser = fallback.browser;
  let browserVersion = fallback.browserVersion;
  let isMobile = fallback.isMobile;

  const uaData = nav.userAgentData;
  if (uaData) {
    if (typeof uaData.mobile === 'boolean') isMobile = uaData.mobile;
    if (uaData.platform) os = uaData.platform;
    const lowBrand = pickBrand(uaData.brands);
    if (lowBrand) {
      browser = lowBrand.browser;
      browserVersion = lowBrand.browserVersion;
    }

    if (typeof uaData.getHighEntropyValues === 'function') {
      try {
        const hi = await uaData.getHighEntropyValues([
          'platform',
          'platformVersion',
          'architecture',
          'model',
          'mobile',
          'fullVersionList',
        ]);
        if (hi.platform) os = hi.platform;
        if (hi.platformVersion) osVersion = hi.platformVersion;
        if (hi.architecture) architecture = hi.architecture;
        if (hi.model) deviceModel = hi.model;
        if (typeof hi.mobile === 'boolean') isMobile = hi.mobile;
        const hiBrand = pickBrand(hi.fullVersionList);
        if (hiBrand) {
          browser = hiBrand.browser;
          browserVersion = hiBrand.browserVersion;
        }
      } catch {
        // High-entropy hints may be blocked by Permissions-Policy; keep low-entropy/UA values.
      }
    }
  }

  let timezone: string | undefined;
  try {
    timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    timezone = undefined;
  }

  const screenInfo = readScreenInfo();
  const cores = typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : undefined;
  const memoryGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : undefined;
  const touchPoints = typeof nav.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0;
  const language = nav.language || '';
  const languages = Array.isArray(nav.languages) ? [...nav.languages] : language ? [language] : [];
  const network = readNetworkInfo(nav);

  const osMajor = osVersion ? osVersion.split('.')[0] : '';
  const signature = fnv1aHex(
    [
      os,
      osMajor,
      architecture ?? '',
      String(isMobile),
      cores ?? '',
      memoryGb ?? '',
      touchPoints,
      screenInfo.width,
      screenInfo.height,
      screenInfo.dpr,
      timezone ?? '',
      language,
    ].join('|'),
  );

  return {
    os,
    ...(osVersion ? { osVersion } : {}),
    ...(architecture ? { architecture } : {}),
    ...(deviceModel ? { deviceModel } : {}),
    browser,
    ...(browserVersion ? { browserVersion } : {}),
    isMobile,
    ...(nav.platform ? { platform: nav.platform } : {}),
    userAgent: ua,
    ...(cores !== undefined ? { cores } : {}),
    ...(memoryGb !== undefined ? { memoryGb } : {}),
    touchPoints,
    screen: screenInfo,
    viewport: {
      width: typeof window !== 'undefined' ? window.innerWidth : 0,
      height: typeof window !== 'undefined' ? window.innerHeight : 0,
    },
    ...(timezone ? { timezone } : {}),
    language,
    languages,
    ...(network ? { network } : {}),
    signature,
  };
}

/**
 * Summarizes connected video/audio input devices and flags common virtual
 * camera drivers. Labels are populated only after permission is granted in the
 * calling origin.
 */
export async function inspectMediaDevices(): Promise<MediaDevicesSummary | undefined> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return undefined;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs: MediaDeviceSummaryItem[] = [];
    const audioInputs: MediaDeviceSummaryItem[] = [];

    for (const dev of devices) {
      if (dev.kind !== 'videoinput' && dev.kind !== 'audioinput') continue;
      const item: MediaDeviceSummaryItem = {
        kind: dev.kind,
        label: dev.label || '',
        ...(dev.groupId ? { groupIdHash: fnv1aHex(dev.groupId) } : {}),
      };
      if (dev.kind === 'videoinput') videoInputs.push(item);
      else audioInputs.push(item);
    }

    const hasReadableVideoLabel = videoInputs.some((v) => v.label.length > 0);
    return {
      videoInputs,
      audioInputs,
      ...(hasReadableVideoLabel
        ? { virtualCameraSuspected: videoInputs.some((v) => VIRTUAL_CAM_PATTERN.test(v.label)) }
        : {}),
    };
  } catch {
    return undefined;
  }
}
