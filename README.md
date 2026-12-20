# IPA Manager

Десктопное приложение на Electron: скачивает IPA из покупок App Store (в том числе удалённых из магазина) и ставит их на iPhone по USB.

- **ipatool** устанавливать не нужно: при сборке он скачивается, его контрольная сумма сверяется, и он кладётся в приложение (universal-бинарник).
- **История покупок** собирается во встроенном окне Electron с reportaproblem.apple.com. Ни Python, ни Playwright, ни внешний браузер не нужны.
- **Проверка аккаунта.** Приложение сверяет, что на сайте Apple вошли под тем же Apple ID, что и в ipatool. Источники: email в форме входа, данные аккаунта в ответах Apple и пересечение списков покупок. Если аккаунты не совпадают, сессия сайта сбрасывается.
- **Установка на iPhone** идёт напрямую через usbmuxd (`appium-ios-device`). libimobiledevice не нужен.

```bash
npm install
npm start      # разработка
npm run dist   # dist/IPA Manager-*.dmg (universal)
```

Данные хранятся в `~/Library/Application Support/IPA Manager/` (папки `downloads/` и `history/`).
