import { CoreFailure } from "../api/core";
import { t } from "../i18n";
import { useApp } from "./store";

type Policy = "skip" | "number" | "replace";
type Options = { directory?: string; onConflict?: Policy };
export class ExportCancelled extends Error { override name = "ExportCancelled"; }
export class Delivery {
  private options: Options = {};
  private cancelled = false;
  constructor(private batch = false) {}

  async run<T>(write: (params: Options) => Promise<T>): Promise<T> {
    if (this.cancelled) throw new ExportCancelled();
    if (!this.options.directory) {
      const key = "otto.lastExportDirectory";
      const [directory] = await window.otto.files.pick("folder", localStorage.getItem(key) ?? undefined);
      if (!directory) {
        this.cancelled = true;
        throw new ExportCancelled();
      }
      this.options.directory = directory;
      localStorage.setItem(key, directory);
    }
    try {
      return await this.check(await write(this.options));
    } catch (e) {
      if (!(e instanceof CoreFailure) || e.wire.code !== "export-exists" || this.options.onConflict) throw e;
      const choice = await window.otto.files.conflict(String(e.wire.args.path), this.batch);
      if (!choice) {
        this.cancelled = true;
        throw new ExportCancelled();
      }
      this.options.onConflict = choice;
      return this.check(await write(this.options));
    }
  }

  private check<T>(result: T) {
    if (result && typeof result === "object" && "skipped" in result && result.skipped === true) {
      useApp.getState().toast({ text: t("delivery.skipped") });
      throw new ExportCancelled();
    }
    return result;
  }
}

export function deliver<T>(drag: boolean, write: (params: Options) => Promise<T>, session?: Delivery) {
  return drag ? write({}) : (session ?? new Delivery()).run(write);
}
