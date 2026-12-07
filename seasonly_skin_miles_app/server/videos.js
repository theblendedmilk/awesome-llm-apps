'use strict';
// Ritual videos live in a site-wide Netlify Blobs store.
// Region eu-central-1 is EU (Frankfurt). Site-wide stores do not follow the
// server region unless it is passed on every call:
// https://docs.netlify.com/build/data-and-storage/netlify-blobs/
const { getStore } = require('@netlify/blobs');

const STORE = 'ritual-videos';
const REGION = 'eu-central-1';

function store() {
  return getStore(STORE, { region: REGION });
}

async function putVideo(key, body) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
  await store().set(key, data);
}

async function getVideo(key) {
  const data = await store().get(key, { type: 'arrayBuffer' });
  if (!data) return null;
  return Buffer.from(data);
}

async function deleteVideo(key) {
  await store().delete(key);
}

module.exports = { STORE, REGION, putVideo, getVideo, deleteVideo };
