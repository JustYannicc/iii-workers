// The files of a commit by the folder they share, so a line can say that folder once. Nothing is left
// out: a file is its folder and what is below it, both whole.

interface Placed {
  readonly file_path: string;
  readonly previous_path?: string;
}
/** Files, and the folder all of them are in; `""` where they share none. */
export interface Group<File> {
  readonly files: readonly File[];
  readonly folder: string;
}

const pathsOf = ({ file_path, previous_path }: Placed) =>
  previous_path === undefined ? [file_path] : [previous_path, file_path];

/** The longest folder every one of the paths is in. */
const folderOf = (paths: readonly string[]) => {
  const [first = [], ...others] = paths.map((path) =>
    path.split("/").slice(0, -1)
  );
  const until = first.findIndex((part, at) =>
    others.some((other) => other[at] !== part)
  );
  return first.slice(0, until === -1 ? undefined : until).join("/");
};

/** A path without the folder it is in. */
export const below = (folder: string, path: string) =>
  folder === "" ? path : path.slice(folder.length + 1);

/**
 * The ways to say the files: as they are, all in the folder they share, or by the folders right below
 * that one. A file moved from one of those into another is in neither, so then there is no such way.
 */
export const groupings = <File extends Placed>(
  files: readonly File[]
): readonly (readonly Group<File>[])[] => {
  const whole = [{ files, folder: "" }];
  const shared = folderOf(files.flatMap(pathsOf));
  const together = shared === "" ? [] : [[{ files, folder: shared }]];
  const apart = Map.groupBy(files, (file) => {
    const [next] = below(shared, folderOf(pathsOf(file))).split("/");
    const isBelow = pathsOf(file).every(
      (path) => below(shared, path).split("/")[0] === next
    );
    return isBelow ? next : "";
  });
  const isMovedAcross = (apart.get("") ?? []).some(
    (file) => file.previous_path !== undefined
  );
  const groups = Array.from(apart.values(), (some) => ({
    files: some,
    folder: folderOf(some.flatMap(pathsOf)),
  }));
  return [
    whole,
    ...together,
    ...(groups.length > 1 && !isMovedAcross ? [groups] : []),
  ];
};
