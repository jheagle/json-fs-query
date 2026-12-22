import { query } from './query'
import { setUp } from 'test-filesystem'
import { configure } from '../utilities/config'

const databasePath = 'array-type-database/'
configure({ databasePath })
setUp.setDefaults(databasePath)

beforeEach(async () => {
  await setUp.beforeEach()
  await query(`create posts (_id int, tags array null, sizes array null, primary key (_id), index (tags));
    insert posts values _id = 1, tags = ['red', 'blank'], sizes = [14, 21];
    insert posts values _id = 2, tags = ['blank', 'red'], sizes = [10, 30];
    insert posts values _id = 3, tags = ['blue'], sizes = [];
    insert posts values _id = 4, tags = [], sizes = ['20'];
    insert posts values _id = 5, tags = null, sizes = null;
    create labels (_id int, name string, primary key (_id));
    insert labels values _id = 1, name = 'red';
    insert labels values _id = 2, name = 'green'`)
})

afterEach(setUp.afterEach)

const ids = async where => (await query(`read posts where ${where}`))[0].map(row => row._id).sort()

describe('conditions on array fields (JFQ-21)', () => {
  test.each([
    ["tags = 'red'", [1, 2]],
    ["tags = ['red', 'blank']", [1]],
    ['tags = []', [4]],
    ["tags != 'red'", [3, 4]],
    ["not (tags = 'red')", [3, 4]],
    ["tags in ['blue', 'red']", [1, 2, 3]],
    ["tags = 'red' and tags = 'blue'", []],
    ["tags = 'blue' or sizes > 25", [2, 3]],
    ['sizes = 14', [1]],
    ["sizes = '14'", []],
    ['sizes > 20', [1, 2]],
    ['sizes between [20, 25]', [1]],
    ['tags is null', [5]]
  ])('%s', async (where, expected) => {
    expect(await ids(where)).toEqual(expected)
  })

  test('update and delete use the same rules', async () => {
    await query("update posts set sizes = [1] where tags = 'blue'")
    expect(await ids('sizes = 1')).toEqual([3])
    await query("delete posts where tags = 'red'")
    expect(await ids('_id > 0')).toEqual([3, 4, 5])
  })

  test('a join on an array finds the rows with that element', async () => {
    const [rows] = await query('read labels.posts on posts.tags = labels.name')
    const found = rows.map(({ name, posts }) => [name, (posts ?? []).map(post => post._id).sort()])
    expect(found.find(([name]) => name === 'red')).toEqual(['red', [1, 2]])
  })

  test('a unique array key still compares whole arrays', async () => {
    await query(`create routes (_id int, stops array, primary key (_id), unique (stops));
      insert routes values _id = 1, stops = [[1], 2]`)
    await query('insert routes values _id = 2, stops = [1]')
    expect((await query('read routes'))[0]).toHaveLength(2)
  })
})
