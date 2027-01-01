# Батя

Помощник Саньку с домашними заданиями на Windows и macOS. Можно написать вопрос или приложить фото, попросить подсказку, объяснение темы или проверку решения.

[Скачать последнюю версию](https://github.com/AlxVoropaev/batya/releases/latest) · [Установка и настройка](docs/chat.md)

## Запуск из исходников

Понадобятся Node.js от 22.12 и npm. Проверено на macOS с Node.js 26.6.0.

На macOS для сборки модуля датчика крышки нужны Xcode Command Line Tools. Перед запуском и сборкой приложения npm вызывает компилятор автоматически. При запуске из исходников без компилятора остаётся калибровка по листу А4.

```sh
npm ci
npm exec -- install-electron
npm start
```

Для ответов нужен ключ OpenAI API. Нажми на шестерёнку рядом с именем, сохрани ключ и отправь вопрос. Запросы оплачиваются с аккаунта API. [Настройка и хранение данных](docs/chat.md).

## Перед первым коммитом

Установи [Gitleaks](https://github.com/gitleaks/gitleaks/releases) 8.30+ и один раз в каждом клоне выполни `npm run hooks:install`. Хук проверяет подготовленные изменения. Если Gitleaks отсутствует, коммит прервётся.

## Проверка и сборка

```sh
npm test
npm run test:ui
npm run build:mac -- --universal
npm run build:win
```

Тест интерфейса открывает Electron в отдельном профиле и имитирует OpenAI. В `dist/` появятся ZIP для macOS (Intel и Apple Silicon) и установщик для Windows x64. Для сборки Mac нужна macOS. [Выпуск релиза и обновления](docs/releases.md).

[Документация](docs/INDEX.md) · [Правила проекта](AGENTS.md)
