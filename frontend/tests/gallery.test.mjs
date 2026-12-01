import assert from "node:assert/strict";
import test from "node:test";
import { appendGalleryPage, loadGalleryCardImage, newerGalleryItems } from "../web/gallery.ts";

const ids = (items) => items.map((item) => item.id);
const newestFirst = (from, to) => Array.from({ length: from - to + 1 }, (_, index) => ({ id: from - index }));

function imageHarness() {
  const assigned = [];
  return { assigned, image: { set src(value) { assigned.push(value); }, onerror: null } };
}

test("cards use public thumbnail URLs and fall back once to the original", () => {
  const { image, assigned } = imageHarness();
  const failures = {};
  let errors = 0;
  const item = { imageUrl: "/images/random/original.jpg", thumbnailUrl: "/images/random/thumb-version.webp" };
  loadGalleryCardImage(item, image, failures, () => errors++);
  assert.deepEqual(assigned, [item.thumbnailUrl]);
  image.onerror();
  assert.deepEqual(assigned, [item.thumbnailUrl, item.imageUrl]);
  image.onerror();
  assert.equal(errors, 1);
  assert.equal(image.onerror, null);
  loadGalleryCardImage(item, image, failures, () => errors++);
  assert.equal(assigned.length, 2);
  assert.equal(errors, 2);
});

test("missing thumbnails use direct HTTPS originals without a blob or proxy request", () => {
  const { image, assigned } = imageHarness();
  loadGalleryCardImage({ imageUrl: "https://img.example/file/random.png", thumbnailUrl: null }, image, {}, () => assert.fail());
  assert.deepEqual(assigned, ["https://img.example/file/random.png"]);
});

test("missing originals show an unavailable placeholder without image requests", () => {
  const { image, assigned } = imageHarness();
  let errors = 0;
  loadGalleryCardImage({ imageUrl: null, thumbnailUrl: null }, image, {}, () => errors++);
  assert.equal(errors, 1);
  assert.deepEqual(assigned, []);
});

test("same original and thumbnail URL is not retried and new versions remain loadable", () => {
  const failures = {};
  const { image, assigned } = imageHarness();
  let errors = 0;
  loadGalleryCardImage({ imageUrl: "/images/a.png", thumbnailUrl: "/images/a.png" }, image, failures, () => errors++);
  image.onerror();
  assert.deepEqual(assigned, ["/images/a.png"]);
  assert.equal(errors, 1);
  loadGalleryCardImage({ imageUrl: "/images/a.png", thumbnailUrl: "/images/new.png" }, image, failures, () => errors++);
  assert.deepEqual(assigned, ["/images/a.png", "/images/new.png"]);
});

test("auto-refresh prepends only images newer than every loaded image", () => {
  // 25 images, the first page (25..2) is loaded and image 10 is deleted: the
  // newest page now also returns image 1, which still belongs to page two.
  const loaded = newestFirst(25, 2).filter((item) => item.id !== 10);
  const refreshed = newestFirst(25, 1).filter((item) => item.id !== 10);
  assert.deepEqual(ids(newerGalleryItems(loaded, refreshed)), []);
  assert.deepEqual(ids(newerGalleryItems(loaded, newestFirst(27, 4))), [27, 26]);
  assert.deepEqual(ids(newerGalleryItems([], newestFirst(3, 1))), [3, 2, 1]);
});

test("pagination skips images that are already loaded and keeps order", () => {
  const loaded = [{ id: 30 }, { id: 5 }, { id: 4 }];
  assert.deepEqual(ids(appendGalleryPage(loaded, newestFirst(4, 2))), [30, 5, 4, 3, 2]);
  assert.deepEqual(ids(loaded), [30, 5, 4]);
});
