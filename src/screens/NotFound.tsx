import { Hud } from "../engine/Hud";
import { href } from "../ui/route";
import "./screens.css";
import { t } from "../i18n";

export function NotFound({ title = t.screens.notFound }: { title?: string }) {
  return (
    <>
      <Hud />
      <section className="screen-in empty">
        <h1>{title}</h1>
        <a className="btn" href={href.home()}>{t.common.home}</a>
      </section>
    </>
  );
}
