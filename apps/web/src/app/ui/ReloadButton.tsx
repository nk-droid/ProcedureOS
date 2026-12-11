import { Msg } from '../i18n/Msg.js';

/** Reloads the app: the action of shell failures that only a fresh page can clear. */
export function ReloadButton(): React.JSX.Element {
  return (
    <button
      type="button"
      className="pos-button pos-button--primary"
      onClick={() => {
        window.location.reload();
      }}
    >
      <Msg id="pos.shell.reload" />
    </button>
  );
}
