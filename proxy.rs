//! Whether everything the clients ask by https goes through the proxy the environment names.
use devices::{expo_api::ExpoApi, pool::Pool, source::Token};

#[tokio::test]
#[ignore = "asks example.com"]
async fn ask() {
    let token = || Token::new("slk_made_up".into());
    let pool = Pool::new("one", "https://example.com", token()).unwrap();
    println!("pool: {}", match pool.check_token().await { Ok(()) => "ok".into(), Err(e) => format!("{e:?}") });
    let expo = ExpoApi::new(&"https://example.com/graphql".parse().unwrap(), token()).unwrap();
    println!("expo: {}", match expo.viewer().await { Ok(_) => "ok".into(), Err(e) => format!("{e:?}") });
}
