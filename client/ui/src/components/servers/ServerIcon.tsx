import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import { avatarUrl } from "@/lib/avatars";
import { cn, initials } from "@/lib/utils";
import { useChatStore } from "@/store/chatStore";

export interface ServerIconProps {
  /** Server display name, used for the initials fallback. */
  name: string;
  /** SHA-256 hex of the uploaded icon; empty means the fallback (P35). */
  iconHash?: string | null;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const sizeClass = {
  sm: "size-6 rounded-md text-[10px]",
  md: "size-8 rounded-md text-[11px]",
  lg: "size-16 rounded-lg text-lg",
} as const;

/**
 * Square server icon with an initials fallback (stage P35).
 *
 * The bytes come from the same content-addressed avatar route as user
 * pictures, so a cached hash never changes. A saved server without a known
 * hash (a bookmark that was never connected here) shows its initials.
 */
export function ServerIcon({
  name,
  iconHash,
  size = "md",
  className,
}: ServerIconProps) {
  const proxy = useChatStore((store) => store.proxy);
  const source = proxy && iconHash ? avatarUrl(proxy, iconHash) : "";

  return (
    <Avatar
      className={cn(sizeClass[size], "rounded-md", className)}
      data-testid="server-icon"
      data-icon-hash={iconHash || undefined}
    >
      {source ? (
        <AvatarImage
          src={source}
          alt=""
          className="rounded-[inherit] object-cover"
          data-testid="server-icon-image"
        />
      ) : null}
      <AvatarFallback
        className="rounded-[inherit] bg-accent/15 font-semibold text-accent"
        aria-label={name}
      >
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
