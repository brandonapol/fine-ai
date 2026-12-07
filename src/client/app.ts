const typingTags = ["INPUT", "TEXTAREA", "SELECT"];

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || typingTags.includes(target.tagName));

const rows = (): HTMLAnchorElement[] =>
  Array.from(document.querySelectorAll<HTMLAnchorElement>("[data-row]"));

const selectedRow = (): HTMLAnchorElement | undefined =>
  rows().find((row) => row.classList.contains("is-selected"));

const moveSelection = (step: number): void => {
  const all = rows();
  if (all.length === 0) {
    return;
  }
  const current = all.findIndex((row) => row.classList.contains("is-selected"));
  const target = current === -1 ? (step > 0 ? 0 : all.length - 1) : current + step;
  const next = all[Math.min(all.length - 1, Math.max(0, target))];
  for (const row of all) {
    row.classList.toggle("is-selected", row === next);
  }
  next?.scrollIntoView({ block: "nearest" });
};

const click = (selector: string): boolean => {
  const element = document.querySelector<HTMLElement>(selector);
  element?.click();
  return element !== null;
};

const quickResolve = (action: string): void => {
  const row = selectedRow();
  const form = document.querySelector<HTMLFormElement>("#quick");
  const field = form?.querySelector<HTMLInputElement>('input[name="action"]');
  const id = row?.dataset.id;
  if (form === null || form === undefined || field === null || field === undefined || !id) {
    return;
  }
  field.value = action;
  form.action = `/decisions/${encodeURIComponent(id)}/resolve`;
  form.submit();
};

const onInbox = (): boolean => rows().length > 0 && document.querySelector("#quick") !== null;

const handlers: Record<string, () => void> = {
  j: () => {
    if (rows().length > 0) {
      moveSelection(1);
    } else {
      click('[data-nav="next"]');
    }
  },
  k: () => {
    if (rows().length > 0) {
      moveSelection(-1);
    } else {
      click('[data-nav="previous"]');
    }
  },
  f: () => {
    if (onInbox()) {
      quickResolve("ratify");
    } else {
      click('[data-action="fine"]');
    }
  },
  d: () => {
    if (onInbox()) {
      quickResolve("dismiss");
    } else {
      click('[data-action="dismiss"]');
    }
  },
  o: () => {
    const row = selectedRow();
    if (row !== undefined) {
      row.click();
      return;
    }
    const override = document.querySelector<HTMLElement>('[data-action="override"]');
    override?.focus();
    override?.scrollIntoView({ block: "center" });
  },
  Enter: () => {
    selectedRow()?.click();
  },
  u: () => {
    click('.crumbs [data-nav="inbox"]');
  },
};

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && event.target instanceof HTMLElement && isTyping(event.target)) {
    event.target.blur();
    return;
  }
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
    return;
  }
  if (isTyping(event.target)) {
    return;
  }
  if (event.key === "Enter" && (selectedRow() === undefined || event.target !== document.body)) {
    return;
  }
  const handler = handlers[event.key];
  if (handler !== undefined) {
    event.preventDefault();
    handler();
  }
});
