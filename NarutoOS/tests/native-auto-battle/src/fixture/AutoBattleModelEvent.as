package fixture
{
    import flash.events.Event;

    public final class AutoBattleModelEvent extends Event
    {
        public var key:String;

        public function AutoBattleModelEvent(key:String)
        {
            super("update");
            this.key = key;
        }
    }
}
