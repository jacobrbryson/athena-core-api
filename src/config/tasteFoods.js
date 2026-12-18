/**
 * The Taste Test mission's 100 foods (2026-12-17), in the order a kid meets
 * them: easy favourites first, then mixed so no stretch is all vegetables.
 * `key` is stored with each answer and must never change once answered;
 * `name` is what the kid reads and what the picture is painted from
 * (provisions.dishImage, shared with meal ideas by name).
 */
const FOODS = [
	["pizza", "Pizza", "meal"], ["strawberries", "Strawberries", "fruit"], ["mac_cheese", "Mac and cheese", "meal"], ["apple", "Apple", "fruit"],
	["chicken_nuggets", "Chicken nuggets", "protein"], ["banana", "Banana", "fruit"], ["pancakes", "Pancakes", "breakfast"], ["carrots", "Carrots", "veg"],
	["grilled_cheese", "Grilled cheese sandwich", "meal"], ["grapes", "Grapes", "fruit"], ["french_fries", "French fries", "side"], ["broccoli", "Broccoli", "veg"],
	["spaghetti", "Spaghetti with meatballs", "meal"], ["watermelon", "Watermelon", "fruit"], ["scrambled_eggs", "Scrambled eggs", "breakfast"], ["corn", "Corn on the cob", "veg"],
	["tacos", "Tacos", "meal"], ["blueberries", "Blueberries", "fruit"], ["yogurt", "Yogurt", "dairy"], ["cucumber", "Cucumber slices", "veg"],
	["hamburger", "Hamburger", "meal"], ["orange", "Orange", "fruit"], ["waffles", "Waffles", "breakfast"], ["green_beans", "Green beans", "veg"],
	["pbj", "Peanut butter and jelly sandwich", "meal"], ["pineapple", "Pineapple", "fruit"], ["popcorn", "Popcorn", "snack"], ["peas", "Peas", "veg"],
	["hot_dog", "Hot dog", "meal"], ["mango", "Mango", "fruit"], ["cheese_stick", "String cheese", "dairy"], ["bell_pepper", "Red bell pepper", "veg"],
	["quesadilla", "Cheese quesadilla", "meal"], ["raspberries", "Raspberries", "fruit"], ["bacon", "Bacon", "protein"], ["tomato", "Tomato", "veg"],
	["chicken_soup", "Chicken noodle soup", "meal"], ["kiwi", "Kiwi", "fruit"], ["toast", "Toast with butter", "breakfast"], ["spinach", "Spinach", "veg"],
	["fried_rice", "Fried rice", "meal"], ["peach", "Peach", "fruit"], ["pretzels", "Pretzels", "snack"], ["sweet_potato", "Sweet potato", "veg"],
	["meatloaf", "Meatloaf", "meal"], ["cantaloupe", "Cantaloupe", "fruit"], ["oatmeal", "Oatmeal", "breakfast"], ["cauliflower", "Cauliflower", "veg"],
	["sushi", "Sushi roll", "meal"], ["pear", "Pear", "fruit"], ["hummus", "Hummus with pita", "snack"], ["mushrooms", "Mushrooms", "veg"],
	["salmon", "Salmon", "protein"], ["cherries", "Cherries", "fruit"], ["cottage_cheese", "Cottage cheese", "dairy"], ["zucchini", "Zucchini", "veg"],
	["burrito", "Bean and cheese burrito", "meal"], ["blackberries", "Blackberries", "fruit"], ["granola_bar", "Granola bar", "snack"], ["asparagus", "Asparagus", "veg"],
	["lasagna", "Lasagna", "meal"], ["pomegranate", "Pomegranate seeds", "fruit"], ["hard_boiled_egg", "Hard-boiled egg", "protein"], ["brussels", "Brussels sprouts", "veg"],
	["chicken_curry", "Chicken curry with rice", "meal"], ["plums", "Plums", "fruit"], ["guacamole", "Guacamole and chips", "snack"], ["kale", "Kale", "veg"],
	["shrimp", "Shrimp", "protein"], ["papaya", "Papaya", "fruit"], ["bagel", "Bagel with cream cheese", "breakfast"], ["beets", "Beets", "veg"],
	["ramen", "Ramen noodles", "meal"], ["coconut", "Coconut", "fruit"], ["edamame", "Edamame", "snack"], ["avocado", "Avocado", "veg"],
	["pork_chop", "Pork chop", "protein"], ["dragon_fruit", "Dragon fruit", "fruit"], ["cheddar", "Cheddar cheese", "dairy"], ["eggplant", "Eggplant", "veg"],
	["stir_fry", "Beef and broccoli stir-fry", "meal"], ["figs", "Figs", "fruit"], ["trail_mix", "Trail mix", "snack"], ["olives", "Olives", "veg"],
	["meatballs_swedish", "Swedish meatballs", "meal"], ["starfruit", "Star fruit", "fruit"], ["tofu", "Tofu", "protein"], ["radishes", "Radishes", "veg"],
	["pad_thai", "Pad thai", "meal"], ["grapefruit", "Grapefruit", "fruit"], ["quinoa", "Quinoa", "grain"], ["artichoke", "Artichoke", "veg"],
	["chili", "Chili", "meal"], ["applesauce", "Applesauce", "fruit"], ["cheese_crackers", "Cheese and crackers", "snack"], ["ants_on_a_log", "Celery with peanut butter", "veg"],
	["falafel", "Falafel", "protein"], ["lychee", "Lychee", "fruit"], ["blue_cheese", "Blue cheese", "dairy"], ["brownie", "Brownie", "treat"],
].map(([key, name, group]) => ({ key, name, group }));

if (FOODS.length !== 100 || new Set(FOODS.map((f) => f.key)).size !== 100) throw new Error("tasteFoods: there must be 100 foods with unique keys");

module.exports = { FOODS };
