/* eslint-disable no-undef */
// MongoDB healthcheck + idempotent replica-set initialisation (mongosh).
//
// Overleaf needs MongoDB to run as a replica set (it uses transactions and
// change streams). Upstream's example only initiates the set from
// /docker-entrypoint-initdb.d, which runs once on an empty data directory.
// Running the initiation from the healthcheck instead covers:
//   - the first boot (empty volume),
//   - restarts (already initiated: nothing to do),
//   - a data volume that was created without --replSet (initiated on the
//     first healthcheck after mongod is started with --replSet).
//
// Exit code 0 (healthy) only once this node is the writable primary, so
// `depends_on: condition: service_healthy` really waits until Overleaf can
// write. The member host must be the name Overleaf uses to reach MongoDB
// (the compose service name), set through MONGO_RS_HOST.

const replSetName = process.env.MONGO_RS_NAME || 'overleaf'
const memberHost = process.env.MONGO_RS_HOST || 'mongo:27017'

try {
  rs.status()
} catch (err) {
  if (err.codeName !== 'NotYetInitialized') {
    throw err
  }
  print(`initiating replica set ${replSetName} with member ${memberHost}`)
  rs.initiate({ _id: replSetName, members: [{ _id: 0, host: memberHost }] })
}

if (!db.hello().isWritablePrimary) {
  print('replica set not ready yet (no writable primary)')
  quit(1)
}
quit(0)
