import { useStore } from "../store";
import { Icon } from "../components/Icon";

const text = {
  mods: {
    ru: ["Моды", "Свой звук смерти, курсор, шрифты и текстуры интерфейса. Файлы будут подменяться при каждом запуске, поэтому переживут обновления Roblox."],
    en: ["Mods", "Your own death sound, cursor, fonts and UI textures. Files are swapped in on every launch, so they survive Roblox updates."],
  },
  activity: {
    ru: ["Активность", "История игр, серверы и регионы, а также статус в Discord — по логам Roblox."],
    en: ["Activity", "Game history, servers and regions, plus your Discord status — from Roblox's logs."],
  },
};

export function Soon({ page }: { page: "mods" | "activity" }) {
  const { lang, t } = useStore();
  const [title, desc] = text[page][lang];
  return (
    <div className="page page--center">
      <div className="soon">
        <div className="soon__icon"><Icon name={page} size={34} /></div>
        <h1>{title}</h1>
        <p className="muted">{desc}</p>
        <span className="chip">{t("soon")}</span>
      </div>
    </div>
  );
}
