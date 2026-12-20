import { More } from './More';

/** Where the source lives. The app links to it so anyone can check what they are running. */
export const REPO_URL = 'https://github.com/apm963/tool-loop';

/**
 * Says what this copy of ToolLoop is: open source, and either purely
 * peer-to-peer or peer-to-peer plus a notification relay, depending on how it
 * was built. `brief` is the one-line form for the first screen.
 */
export function About(props: { brief?: boolean; relayHost: string | null }) {
  const link = (text: string) => (
    <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
      {text}
    </a>
  );
  return props.brief ? (
    <p class="muted about">Free and open source (0BSD). {link('Read the source')}.</p>
  ) : (
    <>
      <p>
        Free and open source, under the 0BSD licence. {link('github.com/apm963/tool-loop')}
      </p>
      <p class="muted">Version {__APP_VERSION__}</p>
      <More>
        <p>
          {props.relayHost
            ? `This copy of ToolLoop is peer-to-peer, with one optional extra. Your tools, circles and records are stored on your devices and passed directly between them. If you turn notifications on, a relay at ${props.relayHost} forwards encrypted notifications to your friends' phones; it cannot read them and keeps nothing.`
            : 'This copy of ToolLoop is entirely peer-to-peer. It has no server of its own: your tools, circles and records are stored on your devices and passed directly between them.'}
        </p>
        <p>
          The licence lets anyone use, change and share ToolLoop with no conditions and no credit required. At the
          address above you can read exactly what this app does, report a problem, or contribute an improvement.
        </p>
      </More>
    </>
  );
}
