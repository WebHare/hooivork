/* The ways to shorten a path by leaving out whole folders, for PathText */

/** The forms of a path from long to short: the path itself, then with ever more of the folders in the middle replaced
    by "…", keeping as many of the first ones as of the last ones (the first ones when it's uneven), and finally only
    "…/" and the last part. The last part is always kept */
export function shortenedPaths(path: string): string[] {
  const parts = path.split("/");
  if (parts.at(-1) === "" && parts.length > 1) { // keep a trailing slash with the last part
    parts.pop();
    parts[parts.length - 1] += "/";
  }
  const last = parts.pop()!;
  const forms = [path];
  for (let keep = parts.length - 1; keep >= 0; --keep) {
    const front = Math.ceil(keep / 2);
    forms.push([...parts.slice(0, front), "…", ...parts.slice(parts.length - (keep - front)), last].join("/"));
  }
  return forms;
}
