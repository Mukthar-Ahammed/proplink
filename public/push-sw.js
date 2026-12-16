/* PropLink web push (ADR-107). Shows the notification and opens the page. */
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = typeof data.title === "string" ? data.title : "PropLink";
  const path =
    typeof data.path === "string" &&
    data.path.startsWith("/") &&
    !data.path.startsWith("//")
      ? data.path
      : "/messages";
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === "string" ? data.body : "You have a new message.",
      tag: typeof data.tag === "string" ? data.tag : undefined,
      data: { path },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.path) || "/messages";
  event.waitUntil(self.clients.openWindow(new URL(path, self.location.origin).href));
});
