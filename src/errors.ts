// English for the messages AniBlox's core (the Rust side) reports in Russian.
// The core writes its errors in Russian; with the interface in English they are translated here,
// at the one place every error passes through on its way to the screen.
// `{...}` marks a part that changes (a number, a name, the reason from Windows): it is carried over,
// and translated too when it is itself one of these messages.

const PAIRS: Array<[string, string]> = [
  // ---- signing in, accounts ----
  ["Нужно войти в аккаунт Roblox", "Sign in to a Roblox account first"],
  ["Вход в Roblox устарел — войдите в этот аккаунт заново", "The Roblox sign-in has expired: sign in to this account again"],
  ["Roblox просит подождать (слишком много запросов). Повторите через минуту.", "Roblox asks to wait (too many requests). Try again in a minute."],
  ["Roblox просит подождать (слишком много запросов)", "Roblox asks to wait (too many requests)"],
  ["Roblox не принял запрос", "Roblox didn't accept the request"],
  ["Roblox не выдал пропуск для запуска", "Roblox didn't give a ticket to launch"],
  ["Не удалось войти", "Couldn't sign in"],
  ["Не удалось открыть окно входа", "Couldn't open the sign-in window"],
  ["Не удалось зашифровать вход", "Couldn't encrypt the sign-in"],
  ["Не удалось зашифровать", "Couldn't encrypt"],
  ["Сохранение входа", "Saving the sign-in"],
  ["Такого аккаунта нет", "There's no such account"],
  ["Аккаунты", "Accounts"],
  ["Адрес", "Address"],

  // ---- launching, links ----
  ["Не удалось запустить Roblox", "Couldn't start Roblox"],
  ["Roblox уже запускается", "Roblox is already starting"],
  ["Roblox уже запущен. Закройте все окна Roblox — после этого несколько окон заработают.", "Roblox is already running. Close every Roblox window, then multiple windows will work."],
  ["Сначала закройте Roblox", "Close Roblox first"],
  ["Слишком длинный номер", "The number is too long"],
  ["В ссылке нет кода приглашения", "The link has no invite code"],
  ["Такие ссылки Roblox открывает только для аккаунта — войдите в AniBlox (кнопка «Войти» сверху)", "Roblox opens these links only for an account: sign in to AniBlox (the Sign in button at the top)"],
  ["Ссылка на сервер устарела — попроси новую", "The server link has expired: ask for a new one"],
  ["Roblox не принял эту ссылку (возможно, она устарела или сервер закрыт)", "Roblox didn't accept this link (it may have expired, or the server is closed)"],
  ["Не понял ссылку. Подойдёт ссылка на игру, на приватный сервер или номер игры (Place ID).", "Couldn't understand the link. Use a link to a game or a private server, or a game number (Place ID)."],
  ["Игра не найдена", "Game not found"],
  ["У игры нет обложки", "The game has no cover"],
  ["Мьютекс занят", "The mutex is taken"],

  // ---- downloading and installing Roblox ----
  ["Канал «{channel}» недоступен (код {code}). Верни канал production.", "Channel \"{channel}\" isn't available (code {code}). Switch back to the production channel."],
  ["Не удалось узнать версию Roblox: {e}", "Couldn't get the Roblox version: {e}"],
  ["Ответ о версии Roblox", "Roblox version response"],
  ["Серверы загрузки Roblox недоступны. Проверьте подключение.", "Roblox's download servers can't be reached. Check your internet."],
  ["Неизвестный формат списка пакетов Roblox", "Unknown format of the Roblox package list"],
  ["Список пакетов Roblox пуст", "The Roblox package list is empty"],
  ["Список пакетов", "Package list"],
  ["Странный номер версии Roblox: {v}", "Odd Roblox version number: {v}"],
  ["Не удалось скачать Roblox: {e}", "Couldn't download Roblox: {e}"],
  ["Не удалось создать папку Roblox (проверьте диск и права)", "Couldn't create the Roblox folder (check the drive and permissions)"],
  ["После установки не найден RobloxPlayerBeta.exe", "RobloxPlayerBeta.exe wasn't found after installing"],
  ["файл повреждён (MD5 не совпал)", "the file is damaged (MD5 mismatch)"],
  ["Открытие пакета", "Opening a package"],
  ["Пакет повреждён", "The package is damaged"],
  ["Распаковка", "Unpacking"],
  ["Папка загрузок", "Downloads folder"],
  ["Запись загрузки", "Saving the download"],
  ["Загрузка оборвалась", "The download was cut off"],
  ["Загрузка", "Download"],
  ["Запись", "Writing"],
  ["код {c}", "code {c}"],

  // ---- Fast Flags, Roblox settings ----
  ["Не удалось записать Fast Flags", "Couldn't write the Fast Flags"],
  ["Папка ClientSettings", "ClientSettings folder"],
  ["Такого профиля нет", "There's no such profile"],
  ["У профиля должно быть имя", "The profile needs a name"],
  ["Неверное имя флага: «{key}»", "Invalid flag name: \"{key}\""],
  ["Закройте Roblox: он перезапишет эти настройки при выходе", "Close Roblox: it overwrites these settings when it exits"],
  ["Файл настроек Roblox не найден — запустите игру хотя бы раз", "Roblox's settings file wasn't found: launch the game at least once"],
  ["Не удалось сохранить настройки Roblox", "Couldn't save Roblox's settings"],

  // ---- mods ----
  ["Не удалось применить мод {m}", "Couldn't apply the mod {m}"],
  ["Не удалось вернуть исходный файл", "Couldn't restore the original file"],
  ["Копия оригинала", "Copy of the original"],
  ["Неизвестный вид мода", "Unknown kind of mod"],
  ["Нужен файл: {list}", "A file is needed: {list}"],
  ["Файл больше 20 МБ — Roblox такие не принимает", "The file is over 20 MB: Roblox doesn't accept those"],
  ["Файл больше 20 МБ", "The file is over 20 MB"],
  ["Это не PNG-картинка", "This isn't a PNG image"],
  ["Курсор {w}×{h} слишком большой: Roblox покажет его пустым. Нужно до 128×128, лучше 64×64 с остриём в центре.", "The {w}×{h} cursor is too big: Roblox shows it empty. Up to 128×128 works, 64×64 with the tip in the centre is best."],
  ["Не удалось скопировать файл", "Couldn't copy the file"],
  ["Папка модов", "Mods folder"],
  ["Свой шрифт эмодзи не выбран", "No emoji font of your own is chosen"],
  ["Нет такого стиля эмодзи", "There's no such emoji style"],
  ["Нет связи с GitHub", "Can't reach GitHub"],
  ["Шрифт эмодзи не скачался", "The emoji font didn't download"],
  ["Скачался не шрифт — повторите позже", "What downloaded isn't a font: try again later"],
  ["Шрифт эмодзи", "Emoji font"],
  ["Не удалось убрать файл", "Couldn't remove the file"],
  ["Нет такого звука", "There's no such sound"],
  ["Звук не найден — Roblox ещё не установлен", "Sound not found: Roblox isn't installed yet"],
  ["Свой звук смерти", "Your death sound"],
  ["Свой звук", "Your sound"],
  ["Свой шрифт", "Your font"],
  ["Шрифт", "Font"],
  ["Эмодзи", "Emoji"],
  ["Курсор", "Cursor"],
  ["Мод", "Mod"],

  // ---- pictures, shortcut ----
  ["Неизвестная картинка", "Unknown picture"],
  ["Нужна картинка: png, jpg, webp или gif", "A picture is needed: png, jpg, webp or gif"],
  ["Картинка больше 12 МБ", "The picture is over 12 MB"],
  ["Не удалось скопировать картинку", "Couldn't copy the picture"],
  ["Картинка не читается", "The picture can't be read"],
  ["Нужна PNG-картинка", "A PNG image is needed"],
  ["Картинка должна быть до 256×256", "The picture must be up to 256×256"],
  ["Картинка", "Picture"],
  ["Иконка", "Icon"],
  ["Рабочий стол не найден", "Couldn't find the desktop"],
  ["Папка значков", "Icons folder"],
  ["Не удалось создать ярлык", "Couldn't create the shortcut"],

  // ---- backups of settings ----
  ["Не удалось создать файл копии", "Couldn't create the backup file"],
  ["Не удалось дописать файл копии", "Couldn't finish the backup file"],
  ["Это не копия настроек AniBlox", "This isn't an AniBlox settings backup"],
  ["Копия повреждена", "The backup is damaged"],
  ["Настройки в копии повреждены", "The settings in the backup are damaged"],
  ["Не удалось восстановить файл", "Couldn't restore a file"],
  ["Копия не найдена", "Backup not found"],
  ["Копия", "Backup"],

  // ---- the system, folders, updates ----
  ["Выберите папку на диске", "Choose a folder on a drive"],
  ["Новая папка не должна лежать внутри старой (и наоборот)", "The new folder can't be inside the old one (or the other way round)"],
  ["Не удалось создать папку (проверьте права на диск)", "Couldn't create the folder (check the drive permissions)"],
  ["Не удалось перенести Roblox", "Couldn't move Roblox"],
  ["Папка занята", "The folder is in use"],
  ["Перенос", "Moving"],
  ["Закройте Roblox, чтобы очистить его кэш и логи", "Close Roblox to clear its cache and logs"],
  ["Очистка", "Cleaning"],
  ["Неизвестная папка", "Unknown folder"],
  ["Не удалось открыть папку", "Couldn't open the folder"],
  ["Не удалось открыть файл", "Couldn't open the file"],
  ["Нет связи с сервером обновлений", "Can't reach the update server"],
  ["Сервер обновлений не ответил", "The update server didn't answer"],
  ["Странная ссылка на установщик", "Odd installer link"],
  ["Не удалось скачать обновление", "Couldn't download the update"],
  ["Не удалось сохранить обновление", "Couldn't save the update"],
  ["Не удалось запустить установщик", "Couldn't start the installer"],
  ["Обновление", "Update"],
  ["Не удалось включить автозапуск", "Couldn't turn on start with Windows"],
  ["Автозапуск", "Start with Windows"],
  ["Не найден путь к AniBlox", "Couldn't find AniBlox's own path"],
  ["Реестр", "Registry"],
  ["Не удалось создать значок в трее", "Couldn't create the tray icon"],
  ["Трей", "Tray"],
  ["Перетаскивание", "Dragging"],
  ["Буфер обмена занят", "The clipboard is busy"],
  ["Буфер обмена", "Clipboard"],
  ["Микшер громкости", "Volume mixer"],
  ["Только для Windows", "Windows only"],
  ["Не удалось создать папку", "Couldn't create the folder"],
  ["Не удалось записать файл", "Couldn't write the file"],
  ["Не удалось сохранить файл", "Couldn't save the file"],
  ["Ошибка JSON", "JSON error"],
  ["Настройки заняты", "The settings are busy"],
  ["Неверные настройки", "Invalid settings"],
  ["Настройки", "Settings"],
  ["Папка AniBlox", "AniBlox folder"],
  ["Папка", "Folder"],
  ["Файл не найден", "File not found"],
  ["Не удалось прочитать файл", "Couldn't read the file"],

  // ---- hotkeys ----
  ["Неизвестное действие: {a}", "Unknown action: {a}"],
  ["Не подходит сочетание: {c}", "This key combination doesn't work: {c}"],

  // ---- servers ----
  ["Не удалось узнать регион: {m}", "Couldn't find out the region: {m}"],
  ["сервер не ответил", "the server didn't answer"],
  ["Не удалось определить город сервера", "Couldn't find the server's city"],
  ["Все свободные серверы — с друзьями. Разрешить попадание к другу можно через правый клик по нему", "Every free server has friends on it. Right-click a friend to allow ending up with them"],
  ["Не удалось определить игру", "Couldn't tell which game"],
  ["Свободных серверов не нашлось", "No free servers found"],

  // ---- account on the AniBlox site ----
  ["Аккаунт не подтверждён на сайте", "The account isn't confirmed on the AniBlox site"],
  ["Аккаунт не подтверждён", "The account isn't confirmed"],
  ["Сайт AniBlox недоступен", "The AniBlox site can't be reached"],
  ["Сайт AniBlox ответил {s}", "The AniBlox site answered {s}"],
  ["Сайт AniBlox не выдал код", "The AniBlox site didn't give a code"],
  ["Сайт AniBlox не выдал ключ", "The AniBlox site didn't give a key"],
  ["Сайт AniBlox не сохранил картинку", "The AniBlox site didn't keep the picture"],
  ["Хранилище сайта не подключено", "The site's storage isn't connected"],
  ["Нет аккаунта", "No account"],
  ["Код устарел, начните заново", "The code has expired, start again"],
  ["Код ещё не виден в профиле Roblox", "The code isn't visible on Roblox yet"],
  ["Roblox не ответил сайту ({s})", "Roblox didn't answer the site ({s})"],
  ["нет связи", "no connection"],
  ["Нужна картинка Roblox", "A Roblox picture is needed"],
  ["Roblox не отдал картинку", "Roblox didn't give the picture"],
  ["Картинка слишком большая", "The picture is too big"],

  // ---- Discord status ----
  ["Discord не ответил", "Discord didn't answer"],
  ["без пояснения", "no reason given"],

  // ---- overlay ----
  ["Права администратора не выданы", "Administrator rights weren't granted"],
  ["Задание для счётчика FPS не создано", "The FPS counter task wasn't created"],

  // ---- avatar ----
  ["Roblox ещё рисует аватар — повторите через пару секунд", "Roblox is still drawing the avatar: try again in a couple of seconds"],

  // ---- Discord, the cloud ----
  ["Сначала нужна ссылка вебхука Discord", "Paste a Discord webhook link first"],
  ["Сначала нужна ссылка вебхука", "Paste a webhook link first"],
  ["Это не ссылка вебхука Discord. Она начинается с https://discord.com/api/webhooks/", "This isn't a Discord webhook link. It starts with https://discord.com/api/webhooks/"],
  ["Discord не принял вебхук — возможно, его удалили в канале", "Discord didn't accept the webhook: it may have been deleted in the channel"],
  ["Discord просит подождать: слишком много сообщений", "Discord asks to wait: too many messages"],
  ["Discord ответил ошибкой {s}", "Discord answered with error {s}"],
  ["Не цвет", "Not a colour"],
  ["Вставьте токен Cloudflare целиком", "Paste the whole Cloudflare token"],
  ["Cloudflare не принял токен. Проверьте, что у него есть права Workers Scripts: Edit и Workers KV Storage: Edit", "Cloudflare didn't accept the token. Check it has the Workers Scripts: Edit and Workers KV Storage: Edit permissions"],
  ["Cloudflare не создал хранилище", "Cloudflare didn't create the storage"],
  ["Cloudflare не сохранил данные ({e})", "Cloudflare didn't save the data ({e})"],
  ["Токен Cloudflare не читается — подключи облако заново", "The Cloudflare token can't be read: connect the cloud again"],
  ["Облако не подключено", "The cloud isn't connected"],
  ["Для списка друзей в облаке нужен вход в аккаунт Roblox в AniBlox", "For the cloud to see your friends, sign in to a Roblox account in AniBlox"],

  // ---- Studio ----
  ["Roblox Studio не установлена", "Roblox Studio isn't installed"],
  ["Не удалось скачать установщик Studio: {e}", "Couldn't download the Studio installer: {e}"],
  ["пришёл не установщик", "what came isn't an installer"],
  ["Не удалось запустить установщик Studio", "Couldn't start the Studio installer"],
  ["Установка Studio не завершилась", "The Studio install didn't finish"],
  ["Установка Studio идёт слишком долго", "The Studio install is taking too long"],
  ["Не удалось запустить Studio", "Couldn't start Studio"],
  ["Studio открывает только файлы .rbxl и .rbxlx", "Studio opens only .rbxl and .rbxlx files"],
  ["Подходят только файлы .rbxl и .rbxlx", "Only .rbxl and .rbxlx files work"],
  ["Ещё ничего не открывалось в Studio", "Nothing has been opened in Studio yet"],
  ["Для списка своих игр нужен вход в аккаунт Roblox", "Sign in to a Roblox account to see your games"],
  ["Не удалось сохранить копию", "Couldn't save a copy"],
  ["Не удалось сделать копию", "Couldn't make a backup"],
  ["Папка копий", "Backups folder"],
  ["Не удалось вернуть копию (файл открыт в Studio?)", "Couldn't restore the backup (is the file open in Studio?)"],
  ["Папка плагинов", "Plugins folder"],
  ["Не удалось переместить плагин", "Couldn't move the plugin"],
  ["Странное имя плагина", "Odd plugin name"],
  ["Не удалось удалить плагин", "Couldn't delete the plugin"],
  ["Не удалось добавить плагин", "Couldn't add the plugin"],
  ["Это не плагины (нужны .rbxm, .rbxmx, .lua): {list}", "These aren't plugins (.rbxm, .rbxmx, .lua are needed): {list}"],
  ["Дай профилю имя", "Give the profile a name"],
  ["Профиль не найден", "Profile not found"],
  ["Не удалось сохранить ключ", "Couldn't save the key"],
  ["Сначала нужен ключ Open Cloud", "An Open Cloud key is needed first"],
  ["Такой файл Roblox не принимает", "Roblox doesn't accept this kind of file"],
  ["Нужен вход в аккаунт Roblox: ассет загружается на него", "Sign in to a Roblox account: the asset is uploaded to it"],
  ["Загрузка ассета", "Uploading the asset"],
  ["Ключ не подходит: проверьте, что у него есть доступ assets (чтение и запись) и текущий IP разрешён", "The key doesn't work: check it has assets access (read and write) and your IP is allowed"],
  ["Roblox не принял файл (код {c})", "Roblox didn't accept the file (code {c})"],
  ["Roblox не принял файл (код {c}) {m}", "Roblox didn't accept the file (code {c}) {m}"],
  ["Roblox не вернул номер загрузки", "Roblox didn't return an upload number"],
  ["Проверка загрузки", "Checking the upload"],
  ["Roblox слишком долго обрабатывает файл — загляни в Creator Hub позже", "Roblox is taking too long with the file: check Creator Hub later"],
  ["Roblox отклонил файл: {m}", "Roblox rejected the file: {m}"],
  ["Roblox не вернул номер ассета", "Roblox didn't return an asset number"],
  ["Rojo не найден. Установите его (например, через Rokit) и повторите", "Rojo wasn't found. Install it (for example with Rokit) and try again"],
  ["В этой папке нет файла *.project.json — это не проект Rojo", "This folder has no *.project.json file: it isn't a Rojo project"],
  ["Не удалось запустить Rojo", "Couldn't start Rojo"],
  ["Rojo сразу закрылся ({s}). Проверьте проект", "Rojo closed right away ({s}). Check the project"],
];

type Rule = { exact?: string; re?: RegExp; en: string; holes: string[] };

const HOLE = /\{[^{}]*\}/g;
const escape = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, "\\$&");

const RULES: Rule[] = PAIRS.map(([ru, en]) => {
  const holes = ru.match(HOLE) ?? [];
  if (!holes.length) return { exact: ru, en, holes };
  const parts = ru.split(HOLE).map(escape);
  return { re: new RegExp("^" + parts.join("([\\s\\S]*?)") + "$"), en, holes };
});
const EXACT = new Map(RULES.filter((r) => r.exact).map((r) => [r.exact!, r.en]));
const PATTERNS = RULES.filter((r) => r.re);

/** The English of a message from the core; anything unknown (Windows' own words, names) stays as it is. */
export function errorInEnglish(msg: string, depth = 0): string {
  const m = msg.trim();
  if (!m || depth > 6 || !/[А-Яа-яЁё]/.test(m)) return msg;
  const exact = EXACT.get(m);
  if (exact) return exact;
  for (const r of PATTERNS) {
    const hit = r.re!.exec(m);
    if (!hit) continue;
    let out = r.en;
    r.holes.forEach((h, i) => (out = out.replace(h, errorInEnglish(hit[i + 1], depth + 1))));
    return out;
  }
  // "what was being done: why it failed" — each side on its own
  const cut = m.indexOf(": ");
  if (cut > 0) return `${errorInEnglish(m.slice(0, cut), depth + 1)}: ${errorInEnglish(m.slice(cut + 2), depth + 1)}`;
  return msg;
}

/** A message in the interface language. */
export const errorIn = (lang: string, msg: string) => (lang === "en" ? errorInEnglish(msg) : msg);
