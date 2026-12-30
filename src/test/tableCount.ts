/** Finds the figure in the bar over the orders table, whose number is bold: "250 tasks", "2 selected". */
export const tableCount = (text: string) => (_: string, el: Element | null) =>
  el?.textContent === text && el.firstElementChild?.tagName === 'B';
