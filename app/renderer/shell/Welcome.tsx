import { ArrowRight, FolderOpen, Info, X } from "lucide-react";
import { useState } from "react";
import { messageOf } from "../api/core";
import logo from "../assets/logo-136.png";
import { Button } from "../components/Button";
import { t } from "../i18n";
import s from "./Welcome.module.css";

export function Welcome({ initialPath, onReady }: { initialPath: string; onReady: () => void }) {
  const [target, setTarget] = useState(initialPath);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState(false);

  async function begin(action: "first" | "open", path: string) {
    setBusy(true);
    setError("");
    try {
      const result = await window.otto.workspace.begin(action, path, action === "first" ? source : undefined);
      if (result.error) setError(result.error);
      else if (result.sourceError) {
        setCreated(true);
        setError(t("workspace.sourceFailed", { reason: result.sourceError }));
      } else onReady();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function pick(kind: "target" | "source" | "open") {
    try {
      const [path] = await window.otto.files.pick("folder");
      if (!path) return;
      setError("");
      if (kind === "open") await begin("open", path);
      else if (kind === "target") setTarget(path);
      else setSource(path);
    } catch (err) {
      setError(messageOf(err));
    }
  }

  function folder(kind: "target" | "source", path: string) {
    return (
      <div className={s.row}>
        <div className={s.path} data-user-data="" title={path}>{path || t("workspace.later")}</div>
        {kind === "source" && path && (
          <Button variant="flat" icon={<X />} aria-label={t("workspace.clearSource")} isDisabled={busy}
            onPress={() => { setSource(""); setError(""); }} />
        )}
        <Button icon={<FolderOpen />} aria-label={t(kind === "target" ? "workspace.location" : "workspace.source") + " · " + t("workspace.chooseFolder")}
          isDisabled={busy} onPress={() => void pick(kind)} data-testid={`welcome-${kind}`}>
          {t("workspace.chooseFolder")}
        </Button>
      </div>
    );
  }

  return (
    <main className={s.page}>
      <div className={s.content}>
        <header className={s.header}>
          <img src={logo} alt="" width={48} height={48} />
          <h1>{t("workspace.welcome")}</h1>
        </header>
        {!created && <>
          <section aria-labelledby="workspace-title">
            <h2 id="workspace-title">{t("workspace.location")}</h2>
            <p>{t("workspace.intro")}</p>
            {folder("target", target)}
            <p className={s.note}><Info size={16} />{t("workspace.keepSeparate")}</p>
          </section>
          <section aria-labelledby="source-title">
            <h2 id="source-title">{t("workspace.source")}</h2>
            <p>{t("workspace.sourceHint")}</p>
            {folder("source", source)}
            <p className={s.example}>{t("workspace.example")}</p>
          </section>
        </>}
        {error && <p role="alert" className={s.error}>{error}</p>}
        <footer className={s.footer}>
          {created ? <Button variant="primary" onPress={onReady}>{t("workspace.enter")}</Button> : <>
            <Button variant="flat" isDisabled={busy} onPress={() => void pick("open")} data-testid="welcome-open">
              {t("workspace.open")}
            </Button>
            <Button variant="primary" isDisabled={busy} onPress={() => void begin("first", target)} data-testid="welcome-start">
              {t(busy ? "workspace.preparing" : "workspace.start")} <ArrowRight size={16} />
            </Button>
          </>}
        </footer>
      </div>
    </main>
  );
}
