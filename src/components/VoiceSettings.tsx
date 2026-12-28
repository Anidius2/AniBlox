import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type VoiceStatus } from "../api";
import { useStore } from "../store";
import { Toggle } from "../pages/SettingsParts";
import { Icon } from "./Icon";

/** Settings → Voice: the assistant on/off (downloads its files), the spoken reply, the commands. */
export function VoiceSettings() {
  const { L, settings, update, fail, toast, confirm } = useStore();
  const [st, setSt] = useState<VoiceStatus | null>(null);
  const [state, setState] = useState("idle");
  useEffect(() => {
    void api.voiceStatus().then(setSt).catch(() => {});
    const a = listen<number | null>("voice:progress", (e) => setSt((s) => (s ? { ...s, progress: e.payload } : s)));
    const b = listen<string>("voice:state", (e) => setState(e.payload));
    return () => {
      void a.then((f) => f());
      void b.then((f) => f());
    };
  }, []);
  if (!settings || !st) return null;
  const key = settings.hotkeys?.voice || "Alt+V";
  const on = settings.voiceAssistant ?? false;
  const busy = st.progress != null;

  const turn = async (v: boolean) => {
    if (!v) return void update({ voiceAssistant: false });
    if (!st.ready) {
      const ok = await confirm(L(
        `Скачать распознавание речи (~${st.sizeMb} МБ)? Оно работает прямо на этом ПК: ваш голос никуда не отправляется.`,
        `Download speech recognition (~${st.sizeMb} MB)? It runs right on this PC: your voice isn't sent anywhere.`,
      ));
      if (!ok) return;
      try {
        setSt({ ...st, progress: 0 });
        setSt(await api.voiceInstall());
      } catch (e) {
        fail(e);
        void api.voiceStatus().then(setSt);
        return;
      }
    }
    await update({ voiceAssistant: true });
    toast(L(`Готово! Зажмите ${key} и скажите команду`, `Done! Hold ${key} and say a command`), "ok");
  };

  const cmds: Array<[string, string, string]> = [
    ["play", "«Запусти Blox Fruits»", "\"Play Blox Fruits\""],
    ["shuffle", "«Случайный сервер в Adopt Me»", "\"Random server in Adopt Me\""],
    ["user", "«Зайди к Максиму»", "\"Join Max\""],
    ["box", "«Включи набор Минимализм»", "\"Turn on the Minimal set\""],
    ["clock", "«Последний сервер»", "\"Last server\""],
    ["activity", "«Покажи последнюю сессию»", "\"Show the last session\""],
    ["star", "«Открой Роблокс» · «Роблокс Студио»", "\"Open Roblox\" · \"Roblox Studio\""],
    ["close", "«Закрой Роблокс»", "\"Close Roblox\""],
  ];

  return (
    <section className="tile">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Голосовой помощник", "Voice assistant")}</span>
          <span className="muted small">{st.supported
            ? L(`Зажмите ${key}, скажите команду и отпустите. Речь распознаётся на этом ПК (Whisper), без интернета и без отправки голоса.`, `Hold ${key}, say a command and let go. Speech is recognised on this PC (Whisper), offline, and your voice isn't sent anywhere.`)
            : L("Пока работает только на обычных (x64) ПК с Windows.", "Works only on regular (x64) Windows PCs for now.")}</span>
        </div>
        <Toggle on={on} label="voice" onChange={(v) => void (st.supported && !busy && turn(v))} />
      </div>
      {busy && (
        <div className="vset__dl">
          <div className="vset__bar"><span style={{ width: `${Math.round((st.progress ?? 0) * 100)}%` }} /></div>
          <span className="muted small">{L(`Скачиваю… ${Math.round((st.progress ?? 0) * 100)}%`, `Downloading… ${Math.round((st.progress ?? 0) * 100)}%`)}</span>
        </div>
      )}
      {on && st.ready && (
        <>
          <div className={`vset__live vset__live--${state}`}>
            <span className="vset__mic"><Icon name="mic" size={18} /></span>
            <span>{state === "listening" ? L("Слушаю…", "Listening…") : state === "thinking" ? L("Распознаю…", "Recognising…") : L(`Зажмите ${key} в любой момент — даже в игре`, `Hold ${key} any time — even in a game`)}</span>
          </div>
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Отвечать голосом", "Answer out loud")}</span>
              <span className="muted small">{L("Голос Windows. Ответ всегда виден и во всплывающем окне.", "Windows' own voice. The answer is always shown in a pop-up too.")}</span>
            </div>
            <button className="btn btn--ghost" onClick={() => void api.voiceTestSpeak()}>{L("Проверить", "Test")}</button>
            <Toggle on={settings.voiceReply ?? true} label="voice-reply" onChange={(v) => void update({ voiceReply: v })} />
          </div>
          <div className="setting setting--col">
            <div className="setting__text">
              <span className="strong">{L("Что можно сказать", "What you can say")}</span>
              <span className="muted small">{L("Клавишу можно сменить во вкладке «Клавиши».", "The key can be changed in the Hotkeys tab.")}</span>
            </div>
            <div className="vset__cmds">
              {cmds.map(([icon, ru, en], i) => (
                <span key={i} className="vset__cmd" style={{ ["--i" as string]: i }}><Icon name={icon} size={14} /> {L(ru, en)}</span>
              ))}
            </div>
          </div>
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Удалить файлы помощника", "Delete the assistant's files")}</span>
              <span className="muted small">{L(`Освободит ~${st.sizeMb} МБ. Помощник выключится.`, `Frees ~${st.sizeMb} MB. The assistant turns off.`)}</span>
            </div>
            <button className="btn btn--ghost" onClick={async () => {
              if (!(await confirm(L("Удалить распознавание речи?", "Delete speech recognition?")))) return;
              try {
                setSt(await api.voiceRemove());
                await update({ voiceAssistant: false });
              } catch (e) { fail(e); }
            }}>{L("Удалить", "Delete")}</button>
          </div>
        </>
      )}
    </section>
  );
}
