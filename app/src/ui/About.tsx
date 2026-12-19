/** Where the source lives. The app links to it so anyone can check what they are running. */
export const REPO_URL = 'https://github.com/apm963/tool-loop';

/**
 * Says that ToolLoop is open source and links to the code. `brief` is the
 * one-line form for the first screen; the full form adds the running version.
 */
export function About(props: { brief?: boolean }) {
  const link = (
    <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
      {props.brief ? 'Read the source' : 'github.com/apm963/tool-loop'}
    </a>
  );
  return props.brief ? (
    <p class="muted about">ToolLoop is free and open source, under the 0BSD licence. {link}.</p>
  ) : (
    <>
      <p>
        ToolLoop is free and open source. Its licence, 0BSD, lets anyone use, change and share it with no conditions
        and no credit required. The code is at {link}: you can read exactly what this app does, report a problem, or
        contribute an improvement.
      </p>
      <p class="muted">Version {__APP_VERSION__}</p>
    </>
  );
}
