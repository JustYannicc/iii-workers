// A board, a list and a card shaped like the ones in Trello's REST reference, with a field the
// contracts do not keep.
export const BOARD_ID = "5abbe4b7ddc1b351ef961414";
export const LIST_ID = "5abbe4b7ddc1b351ef961415";

export const CARD = {
  badges: { comments: 2 },
  closed: false,
  dateLastActivity: "2026-12-01T09:00:00.000Z",
  desc: "Check the **numbers**",
  due: null,
  dueComplete: false,
  id: "5abbe4b7ddc1b351ef961420",
  idBoard: BOARD_ID,
  idLabels: ["5abbe4b7ddc1b351ef961430"],
  idList: LIST_ID,
  idMembers: [],
  labels: [
    {
      color: "green",
      id: "5abbe4b7ddc1b351ef961430",
      idBoard: BOARD_ID,
      name: "",
    },
  ],
  name: "Quarterly report",
  pos: 16_384,
  url: "https://trello.com/c/AbCd1234/1-quarterly-report",
};
