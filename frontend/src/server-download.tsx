import type { MouseEvent, ReactNode } from "react";
import { downloadServerFile } from "./api";

/**
 * Anchor for download URLs that only exist on the server (Data & recovery
 * assets, ListenBrainz original files). The self-hosted production build
 * compiles with __DEMO_MODE__ false, so the click handler folds away and the
 * browser navigates the anchor natively. The demo build enables the flag and
 * delegates the click to the API boundary download seam, which serves a
 * locally generated Blob instead of a server-only URL (ticket #335).
 */
export function ServerDownloadAnchor({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      download
      onClick={
        __DEMO_MODE__
          ? (event: MouseEvent<HTMLAnchorElement>) => {
              if (downloadServerFile(href)) event.preventDefault();
            }
          : undefined
      }
    >
      {children}
    </a>
  );
}
