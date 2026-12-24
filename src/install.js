'use strict';
// Copies an IPA to the iPhone and installs it. `ios` is appium-ios-device.
const fs = require('fs');
const path = require('path');
const { ipaInfo, verifyIpa } = require('./ipa-meta');

const older = (a, b) => a.localeCompare(b, 'en', { numeric: true }) < 0;
const gb = (b) => (b / 1e9).toFixed(1).replace('.', ',') + ' ГБ';

// why this IPA cannot run on this device, or '' when nothing speaks against it
function compatibility(info, device) {
  const { families = [], minOS = '' } = info || {};
  const cls = device.DeviceClass || '';
  // an iPad also runs iPhone apps; an iPhone or iPod only runs family 1
  if (families.length && /iPhone|iPod/.test(cls) && !families.includes(1)) {
    return families.includes(2) ? 'Это приложение только для iPad, на iPhone оно не установится.' : 'Это приложение не поддерживает iPhone.';
  }
  if (minOS && device.ProductVersion && older(device.ProductVersion, minOS)) {
    return `Приложению нужна iOS ${minOS} или новее, а на устройстве iOS ${device.ProductVersion}. Обновите iOS.`;
  }
  return '';
}

const ERRORS = {
  DeviceFamilyNotSupported: 'Приложение не поддерживает это устройство (например, сделано только для iPad).',
  DeviceOSVersionTooLow: 'Приложению нужна более новая iOS. Обновите устройство.',
  IncorrectArchitecture: 'Приложение собрано для другого процессора и на этом устройстве не запустится.',
  PackageExtractionFailed: 'iPhone не смог распаковать приложение.',
  ApplicationVerificationFailed: 'iPhone отклонил подпись приложения. Скачайте IPA заново.',
};

// appium-ios-device throws `Unexpected data: {"Error":…,"ErrorDescription":…}`
function installError(message) {
  let data;
  try { data = JSON.parse(message.slice(message.indexOf('{'))); } catch { return message; }
  if (!data?.Error) return message;
  return ERRORS[data.Error] || [data.Error, data.ErrorDescription].filter(Boolean).join(': ');
}

async function freeSpace(ios, udid) {
  try {
    const lockdown = await ios.utilities.startLockdownSession(udid);
    try { return Number(await lockdown.getValue({ Domain: 'com.apple.disk_usage', Key: 'AmountDataAvailable' })) || 0; } finally { lockdown.close(); }
  } catch { return 0; } // unknown: let the installation itself decide
}

async function copy(ios, udid, local, remote, size, update) {
  const afc = await ios.services.startAfcService(udid);
  try {
    await afc.createDirectory('/PublicStaging').catch(() => {});
    let sent = 0;
    const out = await afc.createWriteStream(remote, { autoDestroy: true });
    await new Promise((resolve, reject) => {
      const inp = fs.createReadStream(local);
      inp.on('data', (c) => { sent += c.length; update({ progress: 0.5 * sent / size, log: 'Копирую на iPhone…' }); });
      // 'close', not 'finish': the file is only closed on the device by then
      out.on('close', resolve).on('error', reject);
      inp.on('error', reject);
      inp.pipe(out);
    });
    const copied = (await afc.getFileInfo(remote)).size;
    if (copied !== size) throw new Error('Файл скопировался на iPhone не полностью. Проверьте кабель или Wi‑Fi и повторите.');
  } finally { afc.close(); }
}

async function cleanup(ios, udid, remote) {
  try {
    const afc = await ios.services.startAfcService(udid);
    try { await afc.deleteDirectory(remote); } finally { afc.close(); }
  } catch { /* the device is gone; the next install overwrites the file */ }
}

async function installIpa({ ios, udid, local, update }) {
  update({ log: 'Проверяю совместимость…' });
  const info = await ipaInfo(local);
  const problem = compatibility(info, await ios.utilities.getDeviceInfo(udid));
  if (problem) throw new Error(problem);
  const { size } = await fs.promises.stat(local);
  // the copy and the unpacked app are on the device at the same time
  const need = size + (info?.unpacked || 0);
  const free = await freeSpace(ios, udid);
  if (free && free < need) throw new Error(`На устройстве не хватает места: нужно около ${gb(need)}, свободно ${gb(free)}.`);

  const remote = `/PublicStaging/${path.basename(local)}`;
  try {
    await copy(ios, udid, local, remote, size, update);
    update({ progress: 0.5, log: 'Устанавливаю…' });
    const proxy = await ios.services.startInstallationProxyService(udid);
    try {
      await proxy.installApplication(remote, {}, 1_800_000);
    } catch (e) {
      const message = String(e.message || e);
      if (!message.includes('PackageExtractionFailed')) throw new Error(installError(message));
      update({ log: 'Проверяю IPA…' });
      throw new Error(`${installError(message)} ${await verifyIpa(local)
        ? 'IPA на компьютере цел: освободите место на iPhone, перезагрузите его и повторите.'
        : 'IPA на компьютере повреждён: удалите его из библиотеки и скачайте заново.'}`);
    } finally { proxy.close(); }
  } finally { await cleanup(ios, udid, remote); }
}

module.exports = { installIpa, compatibility, installError };
