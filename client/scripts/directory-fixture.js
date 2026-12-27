// The IDs come from SQLite. Other E2E scenarios can share this temporary server.
function seedDirectory(db, owner) {
  db.exec('BEGIN');
  const insert = (count, sql, ...args) =>
    db
      .prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<${count}) ${sql}`)
      .run(...args);
  insert(
    5000,
    `INSERT INTO users(username,password_hash,display_name,avatar_color,created_at)
    SELECT printf('contact%04d',i),'fixture',printf('Друг %04d',i),'#114488',i FROM seq`
  );
  db.prepare(`INSERT INTO contacts(user_id,contact_id,created_at)
    SELECT ?, id, id FROM users WHERE username GLOB 'contact[0-9][0-9][0-9][0-9]'`).run(owner);
  insert(
    1000,
    `INSERT INTO hubs(owner_id,name,icon_color,created_at)
    SELECT ?,printf('Канал %04d',i),'#336699',i FROM seq`,
    owner
  );
  db.prepare(`INSERT INTO hub_members(hub_id,user_id,manager,created_at)
    SELECT id,?,0,1 FROM hubs WHERE owner_id=?`).run(owner, owner);
  const hub = db.prepare('SELECT MAX(id) AS id FROM hubs WHERE owner_id=?').get(owner).id;
  db.prepare(`INSERT INTO rooms(hub_id,name,kind,owner_id,position,created_at)
    SELECT id,'Основная','text',?,1,1 FROM hubs WHERE owner_id=? AND id<>?`).run(owner, owner, hub);
  insert(
    120,
    `INSERT INTO rooms(hub_id,name,kind,owner_id,position,created_at)
    SELECT ?,printf('Проект %03d',i),'text',?,i,i FROM seq`,
    hub,
    owner
  );
  db.prepare(`INSERT INTO room_members(room_id,user_id,created_at)
    SELECT id,?,1 FROM rooms WHERE owner_id=?`).run(owner, owner);
  const room = db.prepare('SELECT MAX(id) AS id FROM rooms WHERE hub_id=?').get(hub).id;
  const peer = db.prepare("SELECT id FROM users WHERE username='contact5000'").get().id;
  db.exec('COMMIT');
  return { hub, room, peer };
}
module.exports = { seedDirectory };
