import server from '@adonisjs/core/services/server'

/** Stand-in that `configure` registers its middleware in; the fixture never loads it. */
server.use([])
