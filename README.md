<p align="center">
  <img src="docs/icon.png" width="128" alt="IPA Manager">
</p>

<h1 align="center">IPA Manager</h1>

<p align="center">
  <b>Все ваши покупки из App Store. Даже удалённые.</b><br>
  Скачивает IPA из истории покупок и ставит их на iPhone по USB или Wi‑Fi.
</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/скачать-.dmg%20%7C%20.exe-3346D3" alt="Скачать"></a>
  <img src="https://img.shields.io/badge/macOS%2013+-Apple%20Silicon%20%7C%20Intel-1d1f23" alt="macOS 13+, Apple Silicon и Intel">
  <img src="https://img.shields.io/badge/Windows%2010%2F11-x64-1d1f23" alt="Windows 10/11 x64">
  <img src="https://img.shields.io/badge/Electron-45-1d1f23" alt="Electron 45">
</p>

<p align="center">
  <img src="docs/screenshot.png" alt="Список покупок в IPA Manager" width="900">
</p>

## Возможности

**Покупки**
- Список берётся из истории покупок на reportaproblem.apple.com и пополняется по мере загрузки
- Приложения и подписки показаны раздельно
- Удалённые из App Store приложения помечены, их можно отфильтровать
- Проверка, что на сайте Apple открыт тот же Apple ID. Если аккаунт другой, сессия сайта сбрасывается

**Скачивание**
- Из покупок или через поиск по названию и числовому ID
- Прогресс в мегабайтах и отмена

**Установка на iPhone**
- По USB или по Wi‑Fi, если iPhone в той же сети
- До копирования проверяются модель, версия iOS и свободное место
- Для каждого файла видно, с какого Apple ID он скачан

ipatool уже внутри, а libimobiledevice, Python и внешний браузер не требуются. Только на Windows для связи с iPhone нужны «Устройства Apple» или iTunes.

<p align="center">
  <img src="docs/library.png" alt="Библиотека и подключённый iPhone" width="900">
</p>

## Установка

Обе сборки лежат на странице [релизов](../../releases/latest).

### macOS

1. Скачайте `.dmg`. Сборка одна для Apple Silicon и Intel.
2. Перетащите IPA Manager в «Программы».
3. Приложение не подписано сертификатом Apple, поэтому macOS заблокирует первый запуск. Снимите карантин:

   ```bash
   xattr -cr "/Applications/IPA Manager.app"
   ```

### Windows

1. Скачайте `IPA-Manager-…-windows-x64.exe` и запустите.
2. Установщик не подписан: если SmartScreen остановит запуск, нажмите «Подробнее» → «Выполнить в любом случае».
3. Для связи с iPhone установите [«Устройства Apple»](https://apps.microsoft.com/detail/9np83lwlpz9k) из Microsoft Store (подойдёт и iTunes). Без них скачивание работает, а установка на телефон нет.

## Как пользоваться

1. Войдите в Apple ID и введите код подтверждения.
2. Во втором окне войдите на сайте Apple **под тем же Apple ID**: оттуда загрузится история покупок.
3. Скачайте нужное приложение, оно появится в «Библиотеке».
4. Подключите iPhone, разблокируйте его, нажмите «Доверять», затем «Установить».

Чтобы работать без провода, один раз подключите iPhone кабелем и включите «Показывать этот iPhone, когда он подключен к Wi‑Fi» (на Mac в Finder, на Windows в «Устройствах Apple» или iTunes).

### Установка на чужой iPhone

Если приложение установлено на телефон другого человека с вашего Apple ID, это устройство может появиться в вашем аккаунте, и тогда на нём будут высвечиваться ваши запросы подтверждения входа. Чтобы этого не было:

1. На том телефоне выйдите из вашего аккаунта, если входили в него.
2. В своём аккаунте удалите это устройство: «Настройки» → ваше имя → список устройств (или account.apple.com → «Устройства»).

Приложение останется рабочим.

### Ограничения

- Скачать можно только то, что Apple ещё отдаёт вашему аккаунту. Некоторые удалённые приложения могут быть недоступны.
- IPA привязан к Apple ID, с которого скачан: защита Apple не снимается.

## Данные

Пароль передаётся только Apple: сначала он проверяется на её странице входа в скрытом окне, затем ipatool выполняет вход. Своего сервера у приложения нет. Названия и иконки запрашиваются у iTunes API.

Файлы хранятся в `~/Library/Application Support/IPA Manager/` на macOS и в `%APPDATA%\IPA Manager\` на Windows:

| Путь | Содержимое |
|---|---|
| `downloads/` | скачанные IPA |
| `history/` | история покупок, отдельно для каждого Apple ID |
| `history-sync.log` | журнал синхронизации, содержит email. Не публикуйте его целиком |

## Разработка

Нужен Node.js.

```bash
npm install
npm start       # запуск
npm run dist      # dist/IPA Manager-*.dmg (universal, только на macOS)
npm run dist:win  # dist/IPA-Manager-*-windows-x64.exe
npm run icon    # пересобрать иконку
```

При первом запуске скачивается зафиксированная версия ipatool, её SHA‑256 сверяется с опубликованной в релизе.

| Путь | Что внутри |
|---|---|
| `src/main.js` | ipatool, история покупок, загрузки, установка на устройство |
| `src/password-check.js` | проверка пароля на странице входа Apple |
| `src/install.js` | копирование и установка на iPhone |
| `src/preload.js` | мост между окном и основным процессом |
| `src/renderer/` | интерфейс |
| `src/ipa-meta.js` | название и bundle ID из IPA |
| `scripts/` | загрузка ipatool, сборка иконки, smoke-тест сборки |

## Благодарности

- [ipatool](https://github.com/majd/ipatool): вход и скачивание из App Store
- [appium-ios-device](https://github.com/appium/appium-ios-device): связь с iPhone

Проект не связан с Apple. Используйте его только со своим Apple ID и своими покупками.
