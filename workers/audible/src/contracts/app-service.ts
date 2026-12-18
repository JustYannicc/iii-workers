/**
 * The id of the service connect keeps Audible's app accounts under: a worker that keys something
 * of its own on the account asks connect::accounts::get for that service's `account_id`. Not
 * `audible`: connect keeps the web accounts of the site `audible` under a service of that id.
 */
export const APP_SERVICE = "audible-app";
