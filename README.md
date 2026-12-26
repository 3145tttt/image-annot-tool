# [Русский](#ru) · [English](#en)

<a name="ru"></a>

# Локальная разметка изображений

Браузерный редактор для подготовки наборов данных для сегментации изображений. Можно размечать каждый объект отдельно (сегментация экземпляров) или присваивать пикселям классы (семантическая сегментация). Интерфейс доступен на русском и английском языках.

## Приватность и границы гарантий

**Редактор обрабатывает изображения и разметку в браузере. В этой версии нет отправки содержимого проектов автору, серверной базы проектов, аналитики или облачной синхронизации.** Для работы не требуется учётная запись. Автор не получает через редактор копии ваших изображений и разметки.

Это не гарантия полной конфиденциальности. Важно, откуда загружено приложение, кто имеет доступ к компьютеру и куда вы сохраняете результаты.

- **При открытии сайта** браузер запрашивает файлы приложения и проверяет обновления. Хостинг может регистрировать IP-адрес, время, адрес запроса и сведения о браузере. Автор редактора не контролирует политику хранения журналов чужого хостинга. Загруженный код может измениться при обновлении сайта.
- **При локальном запуске через Docker** браузер получает приложение с вашего компьютера. Публикация сайта не нужна. Контейнер раздаёт статические файлы. Папки с изображениями к нему не подключаются. В конфигурации отключён журнал обращений веб-сервера, но возможны журналы ошибок и системные журналы.
- **В обоих случаях** браузер, расширения, другие программы и пользователи компьютера могут иметь доступ к данным в пределах своих разрешений. Синхронизация папок, резервное копирование и сетевые диски могут создавать копии вне устройства. Редактор не шифрует сохранения и экспортируемые архивы.

## Где остаются данные

| Место                                                     | Что там находится                                                                                                                                                                                                      |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Память браузера                                           | Открытые изображения, рабочие маски, история отмены и промежуточные результаты. История отмены не входит в автосохранение.                                                                                             |
| Файл `.segmentation-project.json` в корне выбранной папки | Разметка, классы, атрибуты, статусы, имя проекта, имена и относительные пути файлов, размеры, время изменения и контрольные суммы части исходников. Сами снимки в этот файл не входят.                                 |
| Локальная база браузера (IndexedDB)                       | Сохранения проектов с такими же данными при работе без записи в папку или при переходе на резервное сохранение. Браузер также может запомнить ссылки на подключённые папки, в том числе после успешной записи на диск. |
| Настройки и кэш сайта                                     | Язык и выбор показа подсказок в localStorage. Для офлайн-работы в кэш помещаются файлы приложения. Редактор не добавляет в этот кэш выбранные снимки.                                                                  |
| Загрузки и экспорт                                        | Полный ZIP содержит исходные файлы вместе с их встроенными метаданными и разметкой. Экспорт разметки может раскрывать имена файлов, классы и атрибуты даже без исходных изображений.                                   |

### Как сохранить и восстановить работу

1. Выберите отдельную папку с нужными изображениями. Редактор просматривает и вложенные папки. Для записи проекта рядом с изображениями нажмите **Открыть папку** и разрешите запись в поддерживаемом браузере. Исходные изображения редактор не перезаписывает.
2. Если запись в папку нежелательна, выберите **Только чтение**. Можно редактировать разметку и читать существующий файл проекта. Изменения сохраняются в браузере. Это также относится к перетаскиванию файлов и работе с импортированным полным ZIP. Сохраните исходники или сам ZIP для повторного открытия.
3. После правок дождитесь статуса **Сохранено в папку** или **Сохранено в IndexedDB**. При сообщении **Диск недоступен · сохранено в IndexedDB** последние правки есть в браузере, а файл на диске может быть устаревшим. При **Ошибке сохранения** не закрывайте вкладку. Скачайте полный ZIP и проверьте его содержимое.
4. Для продолжения откройте ту же папку и подтвердите восстановление. Для браузерной копии используйте тот же профиль и адрес, включая порт и путь. Изменение состава, имён или дат файлов может помешать поиску копии. При переходе с сайта на локальный адрес перенесите проект через **Экспорт → Полный проект с изображениями → Скачать ZIP**, затем **Импорт**.
5. Перед очисткой данных сделайте и проверьте резервную копию. В разделе **Хранилище** различайте удаление браузерной копии, удаление файла проекта на диске и действие **Забыть папку**. Последнее убирает папку из списка и оставляет файлы на месте. После удаления новая правка снова запускает автосохранение.

Остановка контейнера не удаляет данные браузера. Для очистки закройте вкладки редактора, удалите данные сайта и отзовите разрешения на папки в настройках браузера. Отдельно проверьте файлы проекта, загрузки, корзину и резервные копии. Очистка данных сайта может затронуть другие приложения на том же домене и порту. Она не гарантирует безвозвратного стирания данных с устройства.

## Локальный запуск через Docker

Понадобятся локальный Docker Engine версии 28 или новее с поддержкой Linux-контейнеров и Docker Compose v2. В более ранних версиях [публикация порта на localhost](https://docs.docker.com/engine/network/port-publishing/) могла допускать доступ из локальной сети. Используйте доверенную копию репозитория без рабочих данных и секретов. Не кладите изображения в каталог проекта, особенно в `public/` — его содержимое попадает в сборку при обычном запуске без Docker.

1. В терминале перейдите в корень репозитория, где находится `compose.yaml`. Проверьте, что Docker использует локальный движок. При удалённой сборке контекст передаётся другому компьютеру.
2. Соберите образ. Для первой сборки обычно нужен интернет, чтобы получить базовые образы и зависимости. Выполните этот шаг до открытия конфиденциальных данных.

   ```sh
   docker compose build
   ```

3. Запустите уже собранный образ без повторной сборки и скачивания.

   ```sh
   docker compose up -d --no-build --pull never
   docker compose ps
   ```

4. Проверьте привязку порта `127.0.0.1:8080->8080/tcp`. Откройте [http://127.0.0.1:8080/](http://127.0.0.1:8080/). Выберите папку через браузер. Не добавляйте том с исходниками в контейнер. Если порт занят, измените только первый номер порта в `127.0.0.1:8080:8080` и используйте новый адрес.
5. После сохранения работы закройте вкладку и выполните `docker compose down`. Для повторного запуска вернитесь к шагу 3.

### Как перенести образ на компьютер без интернета

На доверенном компьютере с совместимой архитектурой после сборки выполните:

```sh
docker image save -o segmentation-editor.tar segmentation-editor:local
```

Альтернативный способ получить архив для Linux/amd64 — вручную запустить **Actions → Локальный Docker-образ → Run workflow** в репозитории. После успешной проверки скачайте артефакт `segmentation-editor-linux-amd64` и извлеките из него `segmentation-editor.tar`. Готовый образ в публичный реестр не отправляется.

Перенесите `segmentation-editor.tar` и `compose.yaml` в одну папку на целевом компьютере с установленным Docker. Из этой папки выполните:

```sh
docker image load -i segmentation-editor.tar
docker compose up -d --no-build --pull never
```

### Работа с конфиденциальными данными

Привязка порта к `127.0.0.1` ограничивает входящие подключения к серверу. Она не запрещает браузеру или контейнеру выход в интернет.

1. Используйте проверенную версию приложения, отдельный профиль браузера без расширений и синхронизации, локальные папки без облачной синхронизации для исходников и загрузок. Не используйте тот же адрес и порт для недоверенных приложений.
2. Если требуется исключить передачу по сети во время работы, отключите внешние сетевые подключения компьютера до открытия файлов. Оставьте доступ к локальному адресу. Для постоянно изолированной среды перенесите образ описанным выше способом.
3. Сначала проверьте на несекретном примере открытие, разметку, сохранение, экспорт и повторный импорт ZIP без интернета. Во вкладке **Network** инструментов разработчика проверьте адреса запросов страницы. Эта проверка не охватывает другие программы и не доказывает отсутствие передачи после восстановления сети.
4. Храните результаты на защищённом носителе. Учитывайте, что после подключения к сети синхронизация и резервное копирование могут возобновиться.

После сообщения **Приложение готово к работе офлайн** браузер может открыть приложение из кэша по тому же адресу. Кэш может быть очищен. Для автономной работы сохраните образ и копию проекта отдельно.

## Возможности

- Просмотр JPEG, PNG, WebP, BMP и многостраничных TIFF. Настройка яркости, контраста, гаммы и насыщенности без изменения исходников.
- Разметка кистью и полигонами, ластик, редактирование вершин, вырезание отверстий и преобразование масок в полигоны и обратно.
- Выделение по цвету и отделение объекта от фона по рамке и уточняющим штрихам.
- Объединение и вычитание областей, удаление мелких пятен и заполнение отверстий.
- Шаблоны классов, атрибуты объектов, порядок слоёв, видимость и блокировка.
- Лента кадров со статусами, поиск, фильтры, горячие клавиши, отмена и повтор действий.
- Импорт и экспорт разметки в форматах COCO JSON, PNG-масок с идентификаторами классов или цветовой палитрой и YOLO Segmentation. Перенос полного проекта в ZIP.

## Первая разметка

1. Откройте папку с изображениями. Для тренировки выберите **Открыть демо-пример**. Изменения в демо не сохраняются.
2. Во вкладке **Классы** создайте класс или импортируйте шаблон `classes-template.json`. Выберите класс во вкладке **Объекты**.
3. Нажмите **B** и закрасьте объект кистью или нажмите **N**, обведите границу щелчками и замкните полигон клавишей **Enter**.
4. Проверьте границы, отметьте кадр как **Готово** и нажмите **F**, чтобы перейти к следующему кадру.
5. Откройте **Экспорт** и выберите формат разметки или полный проект. Чтобы продолжить работу из резервной копии, откройте **Импорт** и выберите ZIP целиком.

В разделе **Помощь** собраны инструкции и советы. Нажмите **?** или **F1**, чтобы открыть список горячих клавиш.

## Сборка без Docker и публикация

Для локальной сборки нужны Node.js 22.12 или новее и npm. В корне репозитория выполните команды ниже.

```sh
npm ci
npm run build
npm run preview
```

Откройте адрес, который появится в терминале. Для разработки используйте `npm run dev`. Офлайн-режим доступен в собранной версии.

Для публикации разместите содержимое каталога `dist/` на статическом хостинге с HTTPS. Отдельный сервер обработки изображений и база данных не требуются.

## Как создан проект

По заявлению автора репозитория, весь прикладной код редактора сгенерирован большими языковыми моделями (LLM) и программными агентами. Автор только формулировал запросы (промпты) и не писал код вручную. В проекте также используются сторонние библиотеки, на которые распространяются их собственные лицензии.

---

<a name="en"></a>

# Local image annotation

Prepare image segmentation datasets in your browser. Label individual objects for instance segmentation or assign a class to each pixel for semantic segmentation. The interface is available in English and Russian.

## Privacy and limitations

**The editor processes images and annotations in your browser. This version does not send project contents to the author. It has no server-side project database, analytics or cloud synchronization.** You do not need an account. The author receives no copies of your images or annotations through the editor.

This does not guarantee complete privacy. Consider where you get the application, who can access your computer and where you save your work.

- **When you visit a hosted site**, your browser requests application files and checks for updates. The hosting provider may log your IP address, the time, the requested URL and browser information. The author does not control how long other providers retain their logs. Site updates can change the code your browser runs.
- **When you run the editor locally with Docker**, your browser loads it from your computer. You do not need to publish a website. The container serves static files without mounting your image folders. The supplied configuration disables web server access logs. Error logs and system logs may still exist.
- **In either setup**, your browser, extensions, other applications and other users of your computer may have access to data within their permissions. Folder synchronization, backups and network drives can create copies outside your device. The editor does not encrypt saved projects or exported archives.

## Where your data stays

| Location                                            | Contents                                                                                                                                                                                                            |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser memory                                      | Open images, working masks, undo history and intermediate results. Autosave excludes undo history.                                                                                                                  |
| `.segmentation-project.json` in the selected folder | Annotations, classes, attributes, frame statuses, project name, file names and relative paths, sizes, modification times and checksums for some source files. The file does not contain the source images.          |
| Browser database (IndexedDB)                        | The same project data when you work without folder write access or the editor falls back to browser storage. The browser may also remember references to connected folders, including after a successful disk save. |
| Site preferences and cache                          | The language and guide preferences are stored in localStorage. The browser caches application files for offline use. The editor does not add your selected images to that cache.                                    |
| Downloads and exports                               | A full project ZIP includes annotations and original files with their embedded metadata. Even an annotations-only export may disclose file names, classes and attributes.                                           |

### Save and restore your work

1. Choose a dedicated folder containing the images you need. The editor also scans subfolders. To save your project alongside the images, click **Open folder** and grant write access in a supported browser. The editor does not overwrite your original images.
2. Choose **Read only** to avoid writing to the folder. You can still load an existing project file and edit annotations. Changes are saved in your browser. Browser storage also applies to files you drag and drop and full projects imported from ZIP. Keep the originals or the ZIP to reopen the project.
3. After editing, wait for **Saved to folder** or **Saved in IndexedDB**. If you see **Disk unavailable · saved in IndexedDB**, the browser has your latest changes, but the disk copy may be out of date. If you see **Save failed**, keep the tab open. Download a full project ZIP and check its contents.
4. To resume, reopen the same folder and confirm restoration. For browser saves, use the same browser profile and URL, including the port and path. Adding, removing, renaming or changing file timestamps can prevent the editor from finding a save. To move from a hosted site to a local address, choose **Export → Full project with images → Download ZIP**, then use **Import** at the new address.
5. Make and verify a backup before clearing data. In **Storage**, deleting a browser copy, deleting a project file on disk and choosing **Forget folder** are separate actions. **Forget folder** removes the folder from the list and leaves files intact. After deleting a save, the next edit restarts autosave.

Stopping the container leaves browser data intact. To clear it, close the editor tabs, clear site data and revoke folder permissions in your browser settings. Check project files, downloads, the trash and backups separately. Clearing site data may affect other applications on the same domain and port. It does not guarantee permanent erasure from the device.

## Run locally with Docker

Use a local Docker Engine 28 or later with Linux container support and Docker Compose v2. Earlier versions could allow other computers on the local network to reach [ports published to localhost](https://docs.docker.com/engine/network/port-publishing/). Use a trusted copy of the repository without private data or secrets. Keep your images outside the repository, especially outside `public/`. A standard build without Docker includes the contents of that directory.

1. Open a terminal in the repository root, where `compose.yaml` is located. Check that Docker uses a local engine. A remote build sends the build context to another computer.
2. Build the image before opening sensitive data. The first build usually requires internet access to download base images and dependencies.

   ```sh
   docker compose build
   ```

3. Start the existing image without rebuilding or downloading it.

   ```sh
   docker compose up -d --no-build --pull never
   docker compose ps
   ```

4. Verify the port binding `127.0.0.1:8080->8080/tcp`. Open [http://127.0.0.1:8080/](http://127.0.0.1:8080/) and select your folder in the browser. Do not mount your image folder in the container. If the port is busy, change only the first port number in `127.0.0.1:8080:8080` and use the new address.
5. Save your work, close the tab and run `docker compose down`. To restart, return to step 3.

### Transfer the image to an offline computer

After building on a trusted computer with a compatible architecture, run the following command.

```sh
docker image save -o segmentation-editor.tar segmentation-editor:local
```

Alternatively, for Linux/amd64, go to **Actions → Локальный Docker-образ → Run workflow** in the repository. After the checks pass, download the `segmentation-editor-linux-amd64` artifact and extract `segmentation-editor.tar`. The workflow does not push the image to a public registry.

Copy `segmentation-editor.tar` and `compose.yaml` into the same folder on the offline computer with Docker installed. Run these commands from that folder.

```sh
docker image load -i segmentation-editor.tar
docker compose up -d --no-build --pull never
```

### Work with sensitive data

Binding the port to `127.0.0.1` restricts incoming connections to the server. It does not block outbound internet access from the browser or container.

1. Use a verified version of the application and a dedicated browser profile with extensions and synchronization disabled. Keep source images and downloads in local folders without cloud synchronization. Avoid running untrusted applications at the same address and port.
2. If you need to prevent network transfers while working, disconnect the computer from external networks before opening files. Keep the local address accessible. For a permanently isolated environment, transfer the image as described above.
3. First try opening, annotating, saving, exporting and reimporting a ZIP offline with a non-sensitive sample. Inspect request URLs in the **Network** tab of your browser’s developer tools. This check covers only the page. It cannot rule out transfers by other programs or after you reconnect.
4. Store results on protected media. Synchronization and backups may resume when you reconnect.

Once you see **Ready for offline use**, the browser can reopen the application from its cache at the same address. The browser may clear the cache. Keep separate copies of the Docker image and the project for offline use.

## Features

- View JPEG, PNG, WebP, BMP and multipage TIFF images. Adjust brightness, contrast, gamma and saturation without modifying the originals.
- Paint masks, erase areas, draw polygons, edit vertices, cut holes and convert between masks and polygons.
- Select regions by color or separate foreground from background using a bounding box and refinement strokes.
- Combine or subtract regions, remove small specks and fill holes.
- Manage class templates, object attributes, layer order, visibility and locking.
- Browse frames by status, search, filter, use keyboard shortcuts and undo or redo edits.
- Import and export COCO JSON, PNG masks with class IDs or a color palette, and YOLO Segmentation annotations. Transfer complete projects as ZIP archives.

## Your first annotation

1. Open an image folder or choose **Open demo** to practice. Demo changes are temporary.
2. In **Classes**, create a class or import a `classes-template.json` template. Select the drawing class in **Objects**.
3. Press **B** to paint an object, or press **N** and click along its boundary. Press **Enter** to close the polygon.
4. Check the boundary, mark the frame as **Done** and press **F** to advance to the next frame.
5. Open **Export** and choose an annotation format or the full project. To resume from a backup, open **Import** and select the entire ZIP.

Open **Help** for instructions and tips. Press **?** or **F1** to view keyboard shortcuts.

## Build without Docker and publish

You need Node.js 22.12 or later and npm. Run these commands from the repository root.

```sh
npm ci
npm run build
npm run preview
```

Open the URL printed in the terminal. Use `npm run dev` for development. Offline mode is available in the production build.

To publish the editor, serve the contents of `dist/` on a static host over HTTPS. No separate image processing server or database is required.

## How the project was created

According to the repository author, large language models (LLMs) and software agents generated all application code for the editor. The author’s role was limited to writing prompts and did not involve writing code by hand. The project also uses third-party libraries under their respective licenses.
