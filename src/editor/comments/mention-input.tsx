import { Avatar, cn } from "@straye/ui";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { Tag } from "~/components/tag";
import { api } from "~/lib/api";
import { useQuery } from "~/lib/live";
import { SendIcon } from "./icons";

// The comment box: a textarea that grows with its text, @mentions of team members (type @ and pick someone), Enter
// to post and Shift Enter for a new line. Mentions are sent as user ids alongside the text, and only those whose
// "@Name" is still in the text when it is posted.

/** Who can be mentioned: names only, so guests (who never see addresses) use the same picker. */
export type Member = { userId: string; name: string; guest: boolean };

export function useMembers(): Member[] {
  const members = useQuery(api.members.mentionable, {});
  return useMemo(() => members ?? [], [members]);
}

export function mentionsIn(text: string, members: Member[], candidates: Iterable<string>): string[] {
  const byId = new Map(members.map((member) => [member.userId, member]));
  return Array.from(new Set(candidates)).filter((userId) => {
    const member = byId.get(userId);
    return member ? text.includes(`@${member.name}`) : false;
  });
}

export function MentionInput({
  initial = "",
  initialMentions = [],
  placeholder,
  autoFocus,
  busy,
  onSubmit,
  onCancel,
  submitLabel = "Post",
  compact = false,
}: {
  initial?: string;
  initialMentions?: string[];
  placeholder: string;
  autoFocus?: boolean;
  busy?: boolean;
  onSubmit: (body: string, mentions: string[]) => Promise<unknown> | undefined;
  onCancel?: () => void;
  submitLabel?: string;
  /** The reply box: one line until you type. */
  compact?: boolean;
}) {
  const members = useMembers();
  const [text, setText] = useState(initial);
  const [picked, setPicked] = useState<string[]>(initialMentions);
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLTextAreaElement | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: grows with every change of text.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [text]);

  useEffect(() => {
    if (autoFocus) requestAnimationFrame(() => ref.current?.focus());
  }, [autoFocus]);

  const matches = query
    ? members.filter((member) => member.name.toLowerCase().includes(query.text.toLowerCase())).slice(0, 6)
    : [];

  const readQuery = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const at = before.lastIndexOf("@");
    if (at < 0 || (at > 0 && !/\s/.test(before[at - 1] ?? ""))) return setQuery(null);
    const typed = before.slice(at + 1);
    if (/\n/.test(typed) || typed.length > 30) return setQuery(null);
    setQuery({ start: at, text: typed });
    setActive(0);
  };

  const pick = (member: Member) => {
    if (!query) return;
    const caret = ref.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, query.start)}@${member.name} ${text.slice(caret)}`;
    setText(next);
    setPicked((current) => [...current, member.userId]);
    setQuery(null);
    const at = query.start + member.name.length + 2;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(at, at);
    });
  };

  const submit = () => {
    const body = text.trim();
    if (!body || busy) return;
    const result = onSubmit(body, mentionsIn(body, members, picked));
    void Promise.resolve(result).then(
      () => {
        setText("");
        setPicked([]);
      },
      () => {},
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation();
    if (query && matches.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((current) => (current + step + matches.length) % matches.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const member = matches[active];
        if (member) pick(member);
        return;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (query) setQuery(null);
      else onCancel?.();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const empty = !text.trim();
  return (
    <div className="relative">
      <div
        className={cn(
          "flex items-end gap-2 rounded-control bg-tray py-[9px] pr-1.5 pl-3 shadow-[inset_0_0_0_1px_transparent] focus-within:bg-card focus-within:shadow-focus",
          compact && empty && "py-[10px]",
        )}
      >
        <textarea
          ref={ref}
          rows={1}
          value={text}
          aria-label={placeholder}
          placeholder={placeholder}
          maxLength={4000}
          onChange={(event) => {
            setText(event.target.value);
            readQuery(event.target.value, event.target.selectionStart);
          }}
          onClick={(event) => readQuery(text, event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          className="min-h-4 flex-1 resize-none bg-transparent text-[13px] leading-[18px] tracking-[-0.01em] text-text outline-none placeholder:text-text-fade"
        />
        {!empty && (
          <button
            type="button"
            aria-label={submitLabel}
            title={`${submitLabel} (Enter)`}
            disabled={busy}
            onClick={submit}
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-white disabled:opacity-50"
          >
            <SendIcon size={13} />
          </button>
        )}
      </div>
      {query && matches.length > 0 && (
        <div
          role="listbox"
          aria-label="Mention someone"
          className="absolute bottom-full left-0 z-10 mb-1.5 w-full rounded-[12px] bg-card p-1 shadow-popup"
        >
          {matches.map((member, index) => (
            <button
              key={member.userId}
              type="button"
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(member);
              }}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-[8px] px-2 text-left text-[13px] leading-4 text-text",
                index === active && "bg-tray",
              )}
            >
              <Avatar name={member.name} src={null} size={20} />
              <span className="truncate">{member.name}</span>
              {member.guest && <Tag>Guest</Tag>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A comment's text with its @mentions picked out. */
export function CommentBody({ body, mentions, members }: { body: string; mentions: string[]; members: Member[] }) {
  const names = members
    .filter((member) => mentions.includes(member.userId))
    .map((member) => `@${member.name}`)
    .sort((a, b) => b.length - a.length);
  if (!names.length) return <>{body}</>;
  const pattern = new RegExp(`(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  return (
    <>
      {body.split(pattern).map((part, index) =>
        names.includes(part) ? (
          <span key={index} className="font-semibold text-accent-text">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
