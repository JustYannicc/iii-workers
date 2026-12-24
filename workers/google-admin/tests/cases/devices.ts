// ChromeOS and mobile devices, printers and print servers.
import * as admin from "../../src/contracts.ts";
import type { Case } from "./case.ts";

const D = "/admin/directory/v1";
const C = `${D}/customer/my_customer`;
const P = `${D}/customers/C01abc/chrome`;
const chromebook = {
  deviceId: "d1",
  model: "Chromebook 14",
  orgUnitPath: "/",
  serialNumber: "SN1",
  status: "ACTIVE",
};
const phone = {
  email: ["ada@example.com"],
  model: "Pixel 9",
  resourceId: "m1",
  status: "APPROVED",
  type: "ANDROID",
};
const printer = {
  displayName: "Floor 2",
  id: "p1",
  makeAndModel: "brother mfc-8840d",
  uri: "ipp://printer.example.com:631",
};
const server = {
  displayName: "CUPS",
  id: "s1",
  uri: "ipps://print.example.com:631",
};

/** Where the worker looks at each before it changes it. */
const D1 = `GET ${C}/devices/chromeos/d1`;
const M1 = `GET ${C}/devices/mobile/m1`;
const P1 = `GET ${P}/printers/p1`;
const S1 = `GET ${P}/printServers/s1`;

export const devices: readonly Case[] = [
  {
    answer: { chromeosdevices: [chromebook], nextPageToken: "c2" },
    contract: admin.listChromeOs,
    input: { query: "status:provisioned" },
    output: { devices: [chromebook], next_page_token: "c2" },
    sent: {
      method: "GET",
      path: `${C}/devices/chromeos`,
      query: { projection: "BASIC", query: "status:provisioned" },
    },
  },
  {
    answer: chromebook,
    contract: admin.getChromeOs,
    input: { device: "d1" },
    output: chromebook,
    sent: {
      method: "GET",
      path: `${C}/devices/chromeos/d1`,
      query: { projection: "BASIC" },
    },
  },
  {
    answer: { ...chromebook, notes: "Loaner" },
    contract: admin.updateChromeOs,
    input: {
      changes: { notes: "Loaner" },
      device: "d1",
      serial_number_now: "SN1",
    },
    output: { ...chromebook, before: { notes: null }, notes: "Loaner" },
    there: { [D1]: chromebook },
    sent: {
      body: { notes: "Loaner" },
      method: "PATCH",
      path: `${C}/devices/chromeos/d1`,
    },
  },
  {
    contract: admin.moveChromeOs,
    input: {
      devices: [{ id: "d1", serial_number_now: "SN1" }],
      org_unit: "/Sales",
    },
    there: { [D1]: chromebook },
    sent: {
      body: { deviceIds: ["d1"] },
      method: "POST",
      path: `${C}/devices/chromeos/moveDevicesToOu`,
      query: { orgUnitPath: "/Sales" },
    },
  },
  {
    answer: {
      changeChromeOsDeviceStatusResults: [
        { deviceId: "d1", response: {} },
        { deviceId: "d2", error: { code: 5, message: "Device not found" } },
      ],
    },
    contract: admin.changeChromeOsStatus,
    input: {
      action: "DISABLE",
      devices: [
        { id: "d1", serial_number_now: "SN1" },
        { id: "d2", serial_number_now: null },
      ],
    },
    output: {
      results: [
        { device: "d1", error: null, succeeded: true },
        { device: "d2", error: "Device not found", succeeded: false },
      ],
    },
    there: {
      [D1]: chromebook,
      [`GET ${C}/devices/chromeos/d2`]: { deviceId: "d2" },
    },
    sent: {
      body: {
        changeChromeOsDeviceStatusAction:
          "CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_DISABLE",
        deviceIds: ["d1", "d2"],
      },
      method: "POST",
      path: `${C}/devices/chromeos:batchChangeStatus`,
    },
  },
  {
    answer: { count: "42" },
    contract: admin.countChromeOs,
    input: { include_child_org_units: true, org_unit: "/Sales" },
    output: { count: 42 },
    sent: {
      method: "GET",
      path: `${C}/devices/chromeos:countChromeOsDevices`,
      query: { includeChildOrgunits: "true", orgUnitPath: "/Sales" },
    },
  },
  {
    answer: { commandId: "9001" },
    contract: admin.issueCommand,
    input: {
      command: "SET_VOLUME",
      device: "d1",
      serial_number_now: "SN1",
      volume: 50,
    },
    output: { command_id: "9001" },
    there: { [D1]: chromebook },
    sent: {
      body: { commandType: "SET_VOLUME", payload: '{"volume":50}' },
      method: "POST",
      path: `${C}/devices/chromeos/d1:issueCommand`,
    },
  },
  {
    answer: {
      commandId: "9001",
      commandResult: { result: "SUCCESS" },
      state: "EXECUTED_BY_CLIENT",
      type: "SET_VOLUME",
    },
    contract: admin.getCommand,
    input: { command_id: "9001", device: "d1" },
    output: {
      commandId: "9001",
      commandResult: { result: "SUCCESS" },
      state: "EXECUTED_BY_CLIENT",
      type: "SET_VOLUME",
    },
    sent: { method: "GET", path: `${C}/devices/chromeos/d1/commands/9001` },
  },
  {
    answer: { mobiledevices: [phone] },
    contract: admin.listMobile,
    input: {},
    output: { devices: [phone], next_page_token: null },
    sent: {
      method: "GET",
      path: `${C}/devices/mobile`,
      query: { projection: "BASIC" },
    },
  },
  {
    answer: phone,
    contract: admin.getMobile,
    input: { device: "m1" },
    output: phone,
    sent: { method: "GET", path: `${C}/devices/mobile/m1` },
  },
  {
    contract: admin.actOnMobile,
    input: {
      action: "block",
      device: "m1",
      model_now: "Pixel 9",
      users_now: ["ada@example.com"],
    },
    there: { [M1]: phone },
    sent: {
      body: { action: "block" },
      method: "POST",
      path: `${C}/devices/mobile/m1/action`,
    },
  },
  {
    contract: admin.wipeMobile,
    input: {
      device: "m1",
      last_sync_now: "2026-12-20T17:30:04.325Z",
      model_now: "Pixel 9",
      users_now: ["ada@example.com"],
      what: "device",
    },
    there: { [M1]: { ...phone, lastSync: "2026-12-20T17:30:04.325Z" } },
    sent: {
      body: { action: "admin_remote_wipe" },
      method: "POST",
      path: `${C}/devices/mobile/m1/action`,
    },
  },
  {
    contract: admin.deleteMobile,
    input: {
      device: "m1",
      model_now: "Pixel 9",
      users_now: ["ada@example.com"],
    },
    there: { [M1]: phone },
    sent: { method: "DELETE", path: `${C}/devices/mobile/m1` },
  },
  {
    answer: { printers: [printer] },
    contract: admin.listPrinters,
    input: { filter: "displayName:Floor*" },
    output: { next_page_token: null, printers: [printer] },
    sent: {
      method: "GET",
      path: `${P}/printers`,
      query: { filter: "displayName:Floor*" },
    },
  },
  {
    answer: printer,
    contract: admin.getPrinter,
    input: { printer: "p1" },
    output: printer,
    sent: { method: "GET", path: `${P}/printers/p1` },
  },
  {
    answer: printer,
    contract: admin.createPrinter,
    input: {
      printer: {
        displayName: "Floor 2",
        makeAndModel: "brother mfc-8840d",
        uri: "ipp://printer.example.com:631",
      },
    },
    output: printer,
    sent: {
      body: {
        displayName: "Floor 2",
        makeAndModel: "brother mfc-8840d",
        uri: "ipp://printer.example.com:631",
      },
      method: "POST",
      path: `${P}/printers`,
    },
  },
  {
    answer: { ...printer, description: "By the kitchen" },
    contract: admin.updatePrinter,
    input: {
      changes: { description: "By the kitchen" },
      name_now: "Floor 2",
      printer: "p1",
    },
    output: {
      ...printer,
      before: { description: null },
      description: "By the kitchen",
    },
    there: { [P1]: printer },
    sent: {
      body: { description: "By the kitchen" },
      method: "PATCH",
      path: `${P}/printers/p1`,
      query: { updateMask: "description" },
    },
  },
  {
    contract: admin.deletePrinter,
    input: { name_now: "Floor 2", printer: "p1" },
    there: { [P1]: printer },
    sent: { method: "DELETE", path: `${P}/printers/p1` },
  },
  {
    answer: {
      failures: [{ errorCode: "INVALID_ARGUMENT", errorMessage: "bad uri" }],
      printers: [printer],
    },
    contract: admin.createPrinters,
    input: {
      printers: [
        { displayName: "Floor 2", uri: "ipp://printer.example.com:631" },
      ],
    },
    output: {
      failures: [{ errorCode: "INVALID_ARGUMENT", errorMessage: "bad uri" }],
      printers: [printer],
    },
    sent: {
      body: {
        requests: [
          {
            parent: "customers/C01abc",
            printer: {
              displayName: "Floor 2",
              uri: "ipp://printer.example.com:631",
            },
          },
        ],
      },
      method: "POST",
      path: `${P}/printers:batchCreatePrinters`,
    },
  },
  {
    answer: { printerIds: ["p1"] },
    contract: admin.deletePrinters,
    input: { printers: [{ id: "p1", name_now: "Floor 2" }] },
    output: { deleted: ["p1"], failures: [] },
    there: { [P1]: printer },
    sent: {
      body: { printerIds: ["p1"] },
      method: "POST",
      path: `${P}/printers:batchDeletePrinters`,
    },
  },
  {
    answer: {
      printerModels: [
        {
          displayName: "Brother MFC-8840D",
          makeAndModel: "brother mfc-8840d",
          manufacturer: "Brother",
        },
      ],
    },
    contract: admin.listPrinterModels,
    input: { filter: "manufacturer:Brother" },
    output: {
      models: [
        {
          displayName: "Brother MFC-8840D",
          makeAndModel: "brother mfc-8840d",
          manufacturer: "Brother",
        },
      ],
      next_page_token: null,
    },
    sent: {
      method: "GET",
      path: `${P}/printers:listPrinterModels`,
      query: { filter: "manufacturer:Brother" },
    },
  },
  {
    answer: { printServers: [server] },
    contract: admin.listPrintServers,
    input: {},
    output: { next_page_token: null, print_servers: [server] },
    sent: { method: "GET", path: `${P}/printServers` },
  },
  {
    answer: server,
    contract: admin.getPrintServer,
    input: { print_server: "s1" },
    output: server,
    sent: { method: "GET", path: `${P}/printServers/s1` },
  },
  {
    answer: server,
    contract: admin.createPrintServer,
    input: {
      print_server: {
        displayName: "CUPS",
        uri: "ipps://print.example.com:631",
      },
    },
    output: server,
    sent: {
      body: { displayName: "CUPS", uri: "ipps://print.example.com:631" },
      method: "POST",
      path: `${P}/printServers`,
    },
  },
  {
    answer: { ...server, displayName: "CUPS 2" },
    contract: admin.updatePrintServer,
    input: {
      changes: { displayName: "CUPS 2" },
      name_now: "CUPS",
      print_server: "s1",
    },
    output: {
      ...server,
      before: { displayName: "CUPS" },
      displayName: "CUPS 2",
    },
    there: { [S1]: server },
    sent: {
      body: { displayName: "CUPS 2" },
      method: "PATCH",
      path: `${P}/printServers/s1`,
      query: { updateMask: "displayName" },
    },
  },
  {
    contract: admin.deletePrintServer,
    input: { name_now: "CUPS", print_server: "s1" },
    there: { [S1]: server },
    sent: { method: "DELETE", path: `${P}/printServers/s1` },
  },
  {
    answer: { printServers: [server] },
    contract: admin.createPrintServers,
    input: {
      print_servers: [
        { displayName: "CUPS", uri: "ipps://print.example.com:631" },
      ],
    },
    output: { failures: [], print_servers: [server] },
    sent: {
      body: {
        requests: [
          {
            parent: "customers/C01abc",
            printServer: {
              displayName: "CUPS",
              uri: "ipps://print.example.com:631",
            },
          },
        ],
      },
      method: "POST",
      path: `${P}/printServers:batchCreatePrintServers`,
    },
  },
  {
    answer: {
      failedPrintServers: [{ errorCode: "NOT_FOUND", printServerId: "s9" }],
      printServerIds: ["s1"],
    },
    contract: admin.deletePrintServers,
    input: {
      print_servers: [
        { id: "s1", name_now: "CUPS" },
        { id: "s9", name_now: null },
      ],
    },
    output: {
      deleted: ["s1"],
      failures: [{ errorCode: "NOT_FOUND", printServerId: "s9" }],
    },
    there: { [S1]: server, [`GET ${P}/printServers/s9`]: { id: "s9" } },
    sent: {
      body: { printServerIds: ["s1", "s9"] },
      method: "POST",
      path: `${P}/printServers:batchDeletePrintServers`,
    },
  },
];
