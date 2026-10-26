export function renderComment(target: HTMLElement, comment: string): void {
  target.innerHTML = comment;
}

export function renderText(target: HTMLElement, text: string): void {
  target.textContent = text;
}
