# Служба Windows

Прототип хоста запускает `service/worker.cjs` под виртуальной служебной учёткой `NT SERVICE\Klodik`. Electron обращается к нему через `%ProgramFiles%\Klodik\host\Klodik.Service.exe --client`. Каждый запуск клиента принимает одну строку JSON из stdin и возвращает одну строку JSON в stdout.

Служба получает SID подключившегося пользователя через Windows impersonation. Клиент сверяет PID сервера канала с PID запущенной службы Klodik через Service Control Manager. Проверка выполняется до передачи запроса. Канал `Klodik.v1` разрешён только перечисленным стандартным пользователям и службе. Подключения с сетевым SID запрещены. Клиентам не выдаётся право создавать экземпляры канала.

## Проверка ноутбука

В обычном PowerShell выполните `powershell.exe -NoProfile -File .\windows\Inspect-Host.ps1`. Отчёт содержит редакцию и сборку Windows, память, свободное место и поддержку виртуализации. Имена пользователей, компьютера, SID и сетевые сведения в отчёт не включены. Скрипт только читает настройки. Он выбирает кандидата для гипервизора, но установка и проверка автозапуска остаются отдельным шагом.

## Сборка и тесты

Нужен .NET SDK 10. Из корня проекта выполните команды.

```powershell
$env:KLODIK_TEST_NODE = (Get-Command node.exe).Source
dotnet run --project windows/test/Policy.Tests.csproj
dotnet build windows/host/Klodik.Service.csproj -c Release
dotnet publish windows/host/Klodik.Service.csproj -c Release -r win-x64 --self-contained true -o windows/publish/host
```

Скрипт `build-bundle.cjs` собирает локальный пакет из готовой публикации хоста и переданного взрослым Windows x64 `node.exe`. Бинарники не скачиваются. В пакете находятся текущий worker и его транзитивные зависимости, включая `app/tutor.cjs`, `app/subjects.mjs` и `app/KLODIK.md`. Конфигурация семьи и ключи в пакет не включаются.

```powershell
node --test windows/test/bundle.test.cjs
node windows/build-bundle.cjs --node-exe "C:\Tools\node-win-x64\node.exe" --host-dir "$PWD\windows\publish\host" --out "$PWD\windows\publish\bundle"
```

Пути должны быть абсолютными. Передавать проверенный Node 22.13 или новее с модулем `node:sqlite`. Выходной каталог должен отсутствовать. При необходимости `--node-sha256` сверяет SHA-256 переданного Node с известной взрослому контрольной суммой. После сборки `manifest.json` содержит контрольные суммы файлов. Изменение кода, которое добавит внешнюю зависимость или динамический import, потребует обновить упаковку. Текущий worker поддерживает локальные задания. Рабочая синхронизация Firebase пока подключена в отдельном деморежиме и требует отдельной интеграции перед установкой в двух домах.

## Контракт с Electron и worker

Запрос клиента имеет только `id`, `operation` и `payload`. ID содержит до 64 ASCII букв, цифр, `_` и `-`. Операции ограничены `plan.list`, `plan.get`, `ask`, `transcribe`, `stop`, `status`. `stop` получает `payload.requestId` другого запроса того же SID. Новое соединение обрабатывается отдельно, поэтому отмена не ждёт завершения запроса модели. Ограничение строки — 10 МиБ в UTF-8, время обработки — 120 секунд.

```json
{"id":"demo","operation":"status","payload":{}}
```

Host передаёт worker строку с теми же полями и добавляет доверенные `callerSid` и `childId`. Worker возвращает `{id, callerSid, result}` либо `{id, callerSid, error}`. `callerSid` нужен для корреляции одновременных запросов разных пользователей. Host удаляет его из ответа клиенту. Child ID берётся из настроек службы. Содержимое `payload` дополнительно проверяет worker. Клиент не может передать SID, child ID, команду оболочки или путь к исполняемому файлу.

Host задаёт worker переменные `KLODIK_DATA_DIR`, `KLODIK_DEVICE_ID`, `KLODIK_CHILD_ID`, `KLODIK_OPENAI_KEY_FILE`, `KLODIK_DAILY_REQUEST_LIMIT` и при наличии `KLODIK_MODEL`. Файл ключа содержит только ключ OpenAI. Папка данных и ключ доступны службе и взрослому. Детские профили не получают этот файл. Для запуска моста вызывающим SID выдаётся право прохода к каталогу программы и чтения и выполнения файлов в подкаталоге `host`.

## Установка на Windows

Скрипт `Install-Service.ps1` ещё не проверен на Windows. Перед применением проверить его на тестовой машине. Нужен взрослый с правами администратора. В `-SourceBundle` передать проверенный пакет, в `-ChildSids` SID разрешённых стандартных пользователей, в `-OpenAIKeyFile` локальный файл ключа вне проекта. Параметры `-DeviceId` и `-ChildId` — условные идентификаторы приложения. Сначала можно посмотреть действия с `-WhatIf`. Служба регистрируется с автоматическим запуском, а немедленный запуск требует `-Start`.

Скрипт не заменяет существующую установку. Он защищает папки в Program Files и ProgramData, затем копирует файлы, регистрирует службу и даёт ей права чтения программы и изменения своих данных. При частичной ошибке остаются защищённые файлы для проверки взрослым.

## Что проверено

На macOS с .NET SDK 10.0.405 прошли 23 проверки конверта JSON и дочернего worker. Проверены параллельные запросы с одинаковым ID от разных SID и отмена только для собственного SID. Windows-проект собран без предупреждений, автономная сборка win-x64 создана. Два теста сборщика проверили состав пакета, контрольные суммы и запуск настоящего worker из собранного каталога на macOS. В тесте использован вымышленный PE-заголовок вместо Windows Node. Полный пакет с настоящим Windows Node ещё не запущен. Реальный SCM, ACL канала, SID, установку, перезагрузку и смену профилей можно подтвердить только на Windows. До этих проверок соответствующие задачи плана остаются открытыми.

Источники по устройству службы — [ServiceBase](https://learn.microsoft.com/en-us/dotnet/api/system.serviceprocess.servicebase), [ACL канала](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights) и [NamedPipeServerStreamAcl](https://learn.microsoft.com/en-us/dotnet/api/system.io.pipes.namedpipeserverstreamacl.create).
