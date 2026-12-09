import { REST } from 'discord.js';

REST.prototype.request = async function () {
  throw new Error('The deployment tests cannot make live Discord requests');
};

REST.prototype.put = async function (route, { body }) {
  process.stdout.write(JSON.stringify([route, body]));
  return body;
};
