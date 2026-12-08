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
    input: { changes: { notes: "Loaner" }, device: "d1" },
    output: { ...chromebook, notes: "Loaner" },
    sent: {
      body: { notes: "Loaner" },
      method: "PATCH",
      path: `${C}/devices/chromeos/d1`,
    },
  },
  {
    contract: admin.moveChromeOs,
    input: { devices: ["d1"], org_unit: "/Sales" },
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
      action: "DEPROVISION",
      deprovision_reason: "RETIRING_DEVICE",
      devices: ["d1", "d2"],
    },
    output: {
      results: [
        { device: "d1", error: null, succeeded: true },
        { device: "d2", error: "Device not found", succeeded: false },
      ],
    },
    sent: {
      body: {
        changeChromeOsDeviceStatusAction:
          "CHANGE_CHROME_OS_DEVICE_STATUS_ACTION_DEPROVISION",
        deprovisionReason: "DEPROVISION_REASON_RETIRING_DEVICE",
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
    input: { command: "SET_VOLUME", device: "d1", payload: '{"volume":50}' },
    output: { command_id: "9001" },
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
    input: { action: "admin_account_wipe", device: "m1" },
    sent: {
      body: { action: "admin_account_wipe" },
      method: "POST",
      path: `${C}/devices/mobile/m1/action`,
    },
  },
  {
    contract: admin.deleteMobile,
    input: { device: "m1" },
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
    input: { changes: { description: "By the kitchen" }, printer: "p1" },
    output: { ...printer, description: "By the kitchen" },
    sent: {
      body: { description: "By the kitchen" },
      method: "PATCH",
      path: `${P}/printers/p1`,
      query: { updateMask: "description" },
    },
  },
  {
    contract: admin.deletePrinter,
    input: { printer: "p1" },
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
    input: { printers: ["p1"] },
    output: { deleted: ["p1"], failures: [] },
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
    input: { changes: { displayName: "CUPS 2" }, print_server: "s1" },
    output: { ...server, displayName: "CUPS 2" },
    sent: {
      body: { displayName: "CUPS 2" },
      method: "PATCH",
      path: `${P}/printServers/s1`,
      query: { updateMask: "displayName" },
    },
  },
  {
    contract: admin.deletePrintServer,
    input: { print_server: "s1" },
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
    input: { print_servers: ["s1", "s9"] },
    output: {
      deleted: ["s1"],
      failures: [{ errorCode: "NOT_FOUND", printServerId: "s9" }],
    },
    sent: {
      body: { printServerIds: ["s1", "s9"] },
      method: "POST",
      path: `${P}/printServers:batchDeletePrintServers`,
    },
  },
];
